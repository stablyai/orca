import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  getDefaultWorkspaceCleanupRules,
  mergeRepoWorkspaceCleanupPolicyInput,
  mergeWorkspaceCleanupRulesInput,
  normalizeLoadedWorkspaceCleanupPolicy,
  normalizeWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { trackDispatchLinks } from '../../bots/bot-item-dispatch-link-refs'
import type { BotItemsRemote } from '../../bots/bot-items-ops'
import { BotItemsStore } from '../../bots/bot-items-store'
import { hasUsageLimitWaitForWorktree } from './workspace-cleanup-bot-runtime-holds'
import { selectBotPRBackfillIds } from './workspace-cleanup-bot-provenance'
import { listAutomationRunsByAutomation } from '../../persistence/scheduling-automations/automation-run-operations'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { updateSettings } from '../../persistence/applying-settings/settings-update'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { shouldRecordWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import {
  BOT_CLEANUP_IDLE_AT,
  BotCleanupTestResources,
  evaluateBotCleanupHarness,
  makeBotCleanupGitFixture,
  makeBotCleanupPRInfo,
  makeBotWorktreeSummary,
  makeStructuredHostStub,
  seedBotWorkerDispatch,
  type StructuredHostStub
} from './workspace-cleanup-bot-test-fixture'

const structuredHostMock = vi.hoisted(() => ({ host: null as StructuredHostStub | null }))

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => structuredHostMock.host,
  setStructuredAgentSessionHost: (next: StructuredHostStub | null) => {
    structuredHostMock.host = next
  }
}))

const resources = new BotCleanupTestResources()

beforeEach(() => {
  structuredHostMock.host = makeStructuredHostStub()
})

afterEach(() => {
  structuredHostMock.host = null
  resources.disposeAll()
})

describe('Option 1: default-ON lossless auto-cleanup for dedicated bot worktrees only', () => {
  it('defaults botWorkspaces ON, keeps human rules OFF, and preserves opt-out across legacy writes and downgrade/re-upgrade', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    expect(defaults.botWorkspaces.enabled).toBe(true)
    expect(defaults.merged.enabled).toBe(false)
    expect(defaults.unchanged.enabled).toBe(false)
    expect(defaults.inactive.enabled).toBe(false)
    expect(defaults.automationRuns.enabled).toBe(false)
    expect(defaults.orchestrationWorkers.enabled).toBe(false)
    expect(defaults.keepWhen).toBe('any-local-files')

    const legacy5 = {
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 3 },
      inactive: { enabled: false, afterDays: 14, action: 'delete' as const },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files' as const
    }
    expect(normalizeWorkspaceCleanupRules(legacy5).botWorkspaces.enabled).toBe(true)

    const optedOut = normalizeWorkspaceCleanupRules({
      ...defaults,
      botWorkspaces: { enabled: false }
    })
    expect(optedOut.botWorkspaces.enabled).toBe(false)

    // Explicit `botWorkspaces: undefined` from a legacy 5-rule client still preserves saved false.
    expect(
      mergeWorkspaceCleanupRulesInput({ ...legacy5, botWorkspaces: undefined }, optedOut)
        .botWorkspaces.enabled
    ).toBe(false)

    // Legacy client switching repo from `off` -> `custom` with 5 rules disabled does NOT re-enable botWorkspaces.
    const offToCustom = mergeRepoWorkspaceCleanupPolicyInput(
      { mode: 'custom', rules: legacy5 },
      { mode: 'off' },
      defaults
    )
    expect(offToCustom?.mode === 'custom' && offToCustom.rules.botWorkspaces.enabled).toBe(false)

    // Legacy client switching repo from global-inherit -> `custom` inherits global opt-out.
    const inheritToCustom = mergeRepoWorkspaceCleanupPolicyInput(
      { mode: 'custom', rules: legacy5 },
      undefined,
      optedOut
    )
    expect(inheritToCustom?.mode === 'custom' && inheritToCustom.rules.botWorkspaces.enabled).toBe(
      false
    )

    // Downgrade to 5-rule build (strips `botWorkspaces`) + re-upgrade preserves explicit opt-out via sibling flag.
    const operations = {
      state: { settings: { workspaceCleanupPolicy: defaults } },
      scheduleSave: vi.fn(),
      notifySettingsChanged: vi.fn(),
      emitChange: vi.fn()
    }
    const savedOptOut = updateSettings(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal settings operations stub.
      operations as unknown as Parameters<typeof updateSettings>[0],
      { workspaceCleanupPolicy: optedOut }
    )
    expect(savedOptOut.botWorkspaceAutoCleanupOptOut).toBe(true)
    const afterDowngradeAndReupgrade = normalizeLoadedWorkspaceCleanupPolicy(
      legacy5,
      savedOptOut.botWorkspaceAutoCleanupOptOut
    )
    expect(afterDowngradeAndReupgrade.botWorkspaces.enabled).toBe(false)

    const projectOff = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: defaults },
      { workspaceCleanupPolicy: { mode: 'off' } }
    )
    expect(projectOff.source).toBe('project-off')
    expect(projectOff.rules.botWorkspaces.enabled).toBe(false)
  })

  it('keeps human, handed-over (bot-hand-over & manual-action), ancestor-handed-over, and human automation worktrees unwatched', async () => {
    const fixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-human',
      worktreeId: fixture.worktreeId,
      createdWorktree: true,
      startedByBot: false
    })

    // 1. Human-started worker (even if currently placed under a bot home): untouched under defaults.
    const humanWorker = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(humanWorker.decided).toEqual({ action: 'keep', cause: 'rules-off' })
    expect(humanWorker.backfillCalls).toBe(0)

    // 2. Local "Hand to bot" (`manual-action`) on a worktree: untouched.
    const localHandover = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        workspaceLineage: { parentWorkspaceKey: 'folder:folder-bot-home' }
      },
      workspaceLineage: {
        [`worktree:${fixture.worktreeId}`]: {
          childWorkspaceKey: `worktree:${fixture.worktreeId}`,
          parentWorkspaceKey: 'folder:folder-bot-home',
          origin: 'manual',
          createdAt: 1,
          capture: { source: 'manual-action', confidence: 'explicit' }
        }
      }
    })
    expect(localHandover.decided).toEqual({ action: 'keep', cause: 'rules-off' })

    // 3. Descendant of a handed-over parent worktree: ancestor handover excludes it.
    const descendantFixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-desc',
      worktreeId: descendantFixture.worktreeId,
      createdWorktree: true,
      startedByBot: true
    })
    const descendant = await evaluateBotCleanupHarness({
      fixture: descendantFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' },
      workspaceLineage: {
        [`worktree:${descendantFixture.worktreeId}`]: {
          childWorkspaceKey: `worktree:${descendantFixture.worktreeId}`,
          parentWorkspaceKey: 'worktree:repo-1::/parent',
          origin: 'orchestration',
          createdAt: 2,
          capture: { source: 'orchestration-context', confidence: 'explicit' }
        },
        'worktree:repo-1::/parent': {
          childWorkspaceKey: 'worktree:repo-1::/parent',
          parentWorkspaceKey: 'folder:folder-bot-home',
          origin: 'manual',
          createdAt: 1,
          capture: { source: 'bot-hand-over', confidence: 'explicit' }
        }
      }
    })
    expect(descendant.decided).toEqual({ action: 'keep', cause: 'rules-off' })

    // 4. Human `new_per_run` automation (`automation.bot === undefined`) nested under bot home: untouched.
    const humanAuto = {
      id: 'auto-human',
      name: 'Human check',
      enabled: true,
      workspaceMode: 'new_per_run',
      workspaceId: null
    } as unknown as Automation
    const humanRun = {
      id: 'run-human',
      automationId: 'auto-human',
      status: 'completed',
      terminalPtyId: null
    } as unknown as AutomationRun
    const humanAutoRes = await evaluateBotCleanupHarness({
      fixture,
      automations: [humanAuto],
      automationRuns: [humanRun],
      worktreeMeta: {
        displayName: 'auto-human',
        automationProvenance: {
          kind: 'created-by-automation',
          automationId: 'auto-human',
          automationRunId: 'run-human',
          automationNameSnapshot: 'Human check',
          automationRunTitleSnapshot: 'Human check',
          executionTargetType: 'local',
          executionTargetId: 'local',
          projectId: fixture.repo.id,
          createdAt: BOT_CLEANUP_IDLE_AT
        }
      } as unknown as WorktreeMeta,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(humanAutoRes.decided).toEqual({ action: 'keep', cause: 'rules-off' })
  })

  it('qualifies clean read-only/no-change settled bot worker worktrees under defaults and respects opt-out', async () => {
    const fixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-readonly',
      worktreeId: fixture.worktreeId,
      createdWorktree: true
    })

    const onByDefault = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(onByDefault.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })

    const optedOut = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' },
      globalRules: { ...getDefaultWorkspaceCleanupRules(), botWorkspaces: { enabled: false } }
    })
    expect(optedOut.decided).toEqual({ action: 'keep', cause: 'rules-off' })
  })

  it('qualifies landed/merged, freshly-revalidated closed-PR bot workers, and settled finished bot automations', async () => {
    const mergedFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-merged',
      worktreeId: mergedFixture.worktreeId,
      createdWorktree: true
    })
    const mergedRes = await evaluateBotCleanupHarness({
      fixture: mergedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(mergedRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })

    const closedFixture = makeBotCleanupGitFixture(resources, {
      branch: 'bot/closed-pr',
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: false
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-closed',
      worktreeId: closedFixture.worktreeId,
      createdWorktree: true
    })
    const closedPR = makeBotCleanupPRInfo({
      number: 202,
      state: 'closed',
      headSha: closedFixture.headOid
    })
    const closedRes = await evaluateBotCleanupHarness({
      fixture: closedFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/closed-pr',
        linkedPR: {
          number: 202,
          state: 'closed',
          title: 'Bot PR',
          url: closedPR.url,
          checksStatus: 'success'
        }
      },
      prCache: {
        [`${closedFixture.repo.id}::bot/closed-pr`]: { data: closedPR, fetchedAt: Date.now() }
      }
    })
    expect(closedRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })

    const autoFixture = makeBotCleanupGitFixture(resources, {
      branch: 'auto-daily',
      commitFeature: false
    })
    const automation = {
      id: 'auto-1',
      name: 'Daily bot check',
      enabled: true,
      workspaceMode: 'new_per_run',
      workspaceId: null,
      bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
    } as unknown as Automation
    const run = {
      id: 'auto-run-1',
      automationId: 'auto-1',
      status: 'completed',
      terminalPtyId: null
    } as unknown as AutomationRun
    const autoRes = await evaluateBotCleanupHarness({
      fixture: autoFixture,
      automations: [automation],
      automationRuns: [run],
      worktreeMeta: {
        displayName: 'auto-daily',
        automationProvenance: {
          kind: 'created-by-automation',
          automationId: 'auto-1',
          automationRunId: 'auto-run-1',
          automationNameSnapshot: 'Daily bot check',
          automationRunTitleSnapshot: 'Daily bot check',
          executionTargetType: 'local',
          executionTargetId: 'local',
          projectId: autoFixture.repo.id,
          createdAt: BOT_CLEANUP_IDLE_AT
        }
      } as unknown as WorktreeMeta,
      summaryOverrides: { bot: 'Eng Bot', branch: 'auto-daily' }
    })
    expect(autoRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })
  })

  it('skips all inventory on human-only hosts, suppresses empty scheduled/settings runs, and keeps dispatch-link cache warm on openItemCleanupRefs reads', async () => {
    const emptyRun = {
      id: 'r1',
      trigger: 'hourly' as const,
      startedAt: 1,
      finishedAt: 2,
      counts: { removed: 0, archived: 0, kept: 0, failed: 0 },
      freedBytes: 0,
      rows: []
    }
    expect(shouldRecordWorkspaceCleanupRun(emptyRun, false)).toBe(false)
    expect(shouldRecordWorkspaceCleanupRun({ ...emptyRun, trigger: 'startup' }, false)).toBe(false)
    expect(shouldRecordWorkspaceCleanupRun({ ...emptyRun, trigger: 'settings' }, false)).toBe(false)
    expect(shouldRecordWorkspaceCleanupRun(emptyRun, true)).toBe(true)
    expect(shouldRecordWorkspaceCleanupRun({ ...emptyRun, trigger: 'run-now' }, false)).toBe(true)

    // openItemCleanupRefs must be a READ_OP so it does not invalidate linkedDispatches cache.
    let linkedDispatchQueries = 0
    const tracked = trackDispatchLinks(
      (around) =>
        ({
          linkedDispatchRefs: () =>
            around('linkedDispatchRefs', async () => {
              linkedDispatchQueries += 1
              return ['ctx-1']
            }),
          openItemCleanupRefs: () => around('openItemCleanupRefs', async () => [])
        }) as unknown as BotItemsRemote
    )
    await tracked.linkedDispatches()
    await tracked.remote.openItemCleanupRefs()
    await tracked.linkedDispatches()
    expect(linkedDispatchQueries).toBe(1)

    // Human-only host (0 bots, 0 bot automations): WorkspaceCleanupRunner performs zero getWorktreePs calls.
    const fixture = makeBotCleanupGitFixture(resources)
    const historyDir = mkdtempSync(join(tmpdir(), 'orca-cleanup-history-'))
    resources.tempDirs.push(historyDir)
    const getWorktreePs = vi.fn(async () => ({
      worktrees: [makeBotWorktreeSummary(fixture, { bot: undefined })],
      truncated: false
    }))
    const store = partialRuntimeStore({
      getRepos: () => [fixture.repo],
      getBots: () => [],
      getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() }),
      getGitHubCache: () => ({ pr: {}, issue: {} }),
      getWorktreeMeta: () => undefined,
      listAutomations: () => [],
      listAutomationRuns: () => [],
      getAllWorkspaceLineage: () => ({}),
      getAllWorktreeLineage: () => ({}),
      getAllCrossStoreWorkspaceLineage: () => ({}),
      getWorkspaceSession: () =>
        ({ openFilesByWorktree: {} }) as unknown as ReturnType<
          NonNullable<RuntimeStore['getWorkspaceSession']>
        >
    })
    const notifyFinished = vi.fn()
    const runtimeRaw = {
      getWorktreePs,
      getExistingOrchestrationDb: () => null,
      getLocalProvider: () => ({ listProcesses: async () => [] }),
      listTerminals: async () => ({ terminals: [], truncated: false }),
      onClientEvent: () => () => {},
      notifyWorkspaceCleanupRunFinished: notifyFinished
    }
    const runner = new WorkspaceCleanupRunner({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal runtime double.
      runtime: runtimeRaw as unknown as OrcaRuntimeService,
      store,
      historyDirectory: historyDir
    })
    const explicitRun = await runner.runNow('run-now')
    expect(explicitRun.rows).toEqual([])
    expect(getWorktreePs).not.toHaveBeenCalled()
    expect(notifyFinished).toHaveBeenCalledTimes(1)
  })

  it('protects ignored build/audit.log, blocks general merged rule on retained/ignored bot worktrees, handles /pull/pull/777 URLs, fails closed on mid-read abort, and indexes unread reports', async () => {
    // 1. Unique ignored build/audit.log in a settled bot worktree is held under strict lossless bot cleanup.
    const buildLogFixture = makeBotCleanupGitFixture(resources)
    writeFileSync(join(buildLogFixture.repo.path, '.git', 'info', 'exclude'), 'build/\n.env\n')
    mkdirSync(join(buildLogFixture.worktreePath, 'build'), { recursive: true })
    writeFileSync(join(buildLogFixture.worktreePath, 'build', 'audit.log'), 'unique log\n')
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, { dispatchId: 'd-buildlog', worktreeId: buildLogFixture.worktreeId })
    const buildLogRes = await evaluateBotCleanupHarness({
      fixture: buildLogFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(buildLogRes.verdict.action).toBe('keep')
    expect(buildLogRes.workspace.input.blockers).toContain('ignored-files')

    // 2. General merged rule + keepWhen=uncommitted cannot bypass lossless ignored-file protection on a bot worktree.
    const envFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    writeFileSync(join(envFixture.repo.path, '.git', 'info', 'exclude'), '.env\n')
    writeFileSync(join(envFixture.worktreePath, '.env'), 'SECRET=1\n')
    seedBotWorkerDispatch(db, { dispatchId: 'd-env-merged', worktreeId: envFixture.worktreeId })
    const mergedAndBotRules = {
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true },
      keepWhen: 'uncommitted' as const
    }
    const envPr = makeBotCleanupPRInfo({
      number: 302,
      state: 'merged',
      headSha: envFixture.headOid,
      url: 'https://github.com/org/app/pull/302'
    })
    const envMergedRes = await evaluateBotCleanupHarness({
      fixture: envFixture,
      db,
      globalRules: mergedAndBotRules,
      prCache: {
        [`${envFixture.repo.path}::bot/task-1`]: {
          data: envPr,
          fetchedAt: BOT_CLEANUP_IDLE_AT
        }
      },
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedPR: {
          number: 302,
          state: 'merged',
          title: 'Merged 302',
          url: envPr.url,
          checksStatus: 'success'
        }
      }
    })
    expect(envMergedRes.verdict).toMatchObject({ action: 'keep', cause: 'ignored-files' })

    // 3. Retained bot worker blocks general merged rule too.
    const retainedFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'd-retained',
      worktreeId: retainedFixture.worktreeId,
      releaseState: 'retained',
      retainedReason: 'user_kept'
    })
    const retainedPr = makeBotCleanupPRInfo({
      number: 303,
      state: 'merged',
      headSha: retainedFixture.headOid,
      url: 'https://github.com/org/app/pull/303'
    })
    const retainedRes = await evaluateBotCleanupHarness({
      fixture: retainedFixture,
      db,
      globalRules: mergedAndBotRules,
      prCache: {
        [`${retainedFixture.repo.path}::bot/task-1`]: {
          data: retainedPr,
          fetchedAt: BOT_CLEANUP_IDLE_AT
        }
      },
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedPR: {
          number: 303,
          state: 'merged',
          title: 'Merged 303',
          url: retainedPr.url,
          checksStatus: 'success'
        }
      }
    })
    expect(retainedRes.verdict).toMatchObject({ action: 'keep', cause: 'agent-running' })

    // 4. Repo literally named `pull` (acme/pull/pull/777/files) matches prNumbers=[777] via idx_item_links_pr_num_v2.
    const itemStore = BotItemsStore.open(':memory:')
    resources.openItemStores.push(itemStore)
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const pullRepoItem = itemStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Pull repo PR',
        status: 'working',
        links: [{ kind: 'url', ref: 'https://github.com/acme/pull/pull/777/files' }]
      },
      botActor,
      BOT_CLEANUP_IDLE_AT
    )
    expect(itemStore.openItemCleanupRefs({ prNumbers: [777] }).map((r) => r.uid)).toEqual([
      pullRepoItem.uid
    ])

    // 5. Aborting signal while readColdState is pending fails closed (returns true).
    const controller = new AbortController()
    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-abort'],
      readColdUsageLimitContinue: async () => {
        controller.abort()
        return undefined
      }
    })
    expect(
      await hasUsageLimitWaitForWorktree({
        summary: makeBotWorktreeSummary(buildLogFixture, { bot: 'Eng Bot' }),
        dispatchSessions: undefined,
        signal: controller.signal
      })
    ).toBe(true)

    // 6. Unread report provenance query uses idx_messages_unread_reports (no full scan of read reports).
    const reportPlan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT m.from_handle, p.dispatch_id AS provenance_dispatch_id
           FROM messages m
           CROSS JOIN message_dispatch_provenance p ON p.message_id = m.id
          WHERE m.read = 0 AND m.type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate')
            AND p.dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all('["d-1"]') as { detail: string }[]
    expect(reportPlan.some((row) => row.detail.includes('idx_messages_unread_reports'))).toBe(true)
  })

  it('fails closed on corrupt orchestration under general merged, preserves awaiting-room/pinned/cursor/cache/run-index invariants', async () => {
    // 1. Corrupt orchestration DB still blocks general merged rule on bot-placed checkouts.
    const corruptFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    const corruptPr = makeBotCleanupPRInfo({
      number: 410,
      state: 'merged',
      headSha: corruptFixture.headOid,
      url: 'https://github.com/org/app/pull/410'
    })
    const mergedRules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }
    const corruptRes = await evaluateBotCleanupHarness({
      fixture: corruptFixture,
      orchestrationDbThrows: true,
      globalRules: mergedRules,
      prCache: {
        [`${corruptFixture.repo.path}::bot/task-1`]: {
          data: corruptPr,
          fetchedAt: BOT_CLEANUP_IDLE_AT
        }
      },
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedPR: {
          number: 410,
          state: 'merged',
          title: 'Merged 410',
          url: corruptPr.url,
          checksStatus: 'success'
        }
      }
    })
    expect(corruptRes.verdict).toMatchObject({ action: 'keep', cause: 'open-bot-item' })

    // 2. Pinned bot worktree skips cold usage-limit reads (0 disk reads); live session with UI-suppressed usageLimitContinue checks cold state.
    const readColdSpy = vi.fn(async () => ({
      state: 'scheduled' as const,
      resetsAt: BOT_CLEANUP_IDLE_AT + 60_000,
      turnItemId: 't-room'
    }))
    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-pinned'],
      readColdUsageLimitContinue: readColdSpy
    })
    const pinnedFixture = makeBotCleanupGitFixture(resources)
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, { dispatchId: 'd-pinned', worktreeId: pinnedFixture.worktreeId })
    const pinnedRes = await evaluateBotCleanupHarness({
      fixture: pinnedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot', isPinned: true }
    })
    expect(pinnedRes.verdict.action).toBe('keep')
    expect(readColdSpy).toHaveBeenCalledTimes(0)

    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-room'],
      readStatusSummary: () => ({ status: 'idle', usageLimitContinue: undefined }),
      readColdUsageLimitContinue: readColdSpy
    })
    expect(
      await hasUsageLimitWaitForWorktree({
        summary: makeBotWorktreeSummary(pinnedFixture, { bot: 'Eng Bot' }),
        dispatchSessions: undefined
      })
    ).toBe(true)
    expect(readColdSpy).toHaveBeenCalledTimes(1)

    // 3. Targeted recheck (advanceCursor: false) and empty eligible list do not reset fleet-wide PR backfill cursor.
    const cursorStore = partialRuntimeStore({ getGitHubCache: () => ({ pr: {}, issue: {} }) })
    const fleetSummaries = Array.from({ length: 20 }, (_, i) => {
      const id = `wt-${String(i).padStart(2, '0')}`
      return makeBotWorktreeSummary(pinnedFixture, {
        worktreeId: id,
        branch: `bot/b-${i}`,
        bot: 'Eng Bot',
        linkedPR: {
          number: 500 + i,
          state: 'open',
          title: `PR ${i}`,
          url: `https://github.com/org/app/pull/${500 + i}`,
          checksStatus: 'pending'
        }
      })
    })
    const policyMap = new Map([
      [
        pinnedFixture.repo.id,
        resolveWorkspaceCleanupPolicy(
          { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() },
          undefined
        )
      ]
    ])
    const repoMap = new Map([[pinnedFixture.repo.id, pinnedFixture.repo]])
    const firstBatch = selectBotPRBackfillIds({
      summaries: fleetSummaries,
      policies: policyMap,
      repos: repoMap,
      store: cursorStore,
      isEligibleForPRBackfill: () => true,
      localFolderKeyOf: () => null,
      siblingsOf: () => []
    })
    expect(firstBatch).toHaveLength(16)
    expect(firstBatch[0]).toBe('wt-00')
    expect(
      selectBotPRBackfillIds({
        summaries: [fleetSummaries[0]!],
        policies: policyMap,
        repos: repoMap,
        store: cursorStore,
        isEligibleForPRBackfill: () => false,
        localFolderKeyOf: () => null,
        siblingsOf: () => [],
        advanceCursor: false
      })
    ).toEqual([])
    const secondBatch = selectBotPRBackfillIds({
      summaries: fleetSummaries,
      policies: policyMap,
      repos: repoMap,
      store: cursorStore,
      isEligibleForPRBackfill: () => true,
      localFolderKeyOf: () => null,
      siblingsOf: () => []
    })
    expect(secondBatch[0]).toBe('wt-16')

    // 4. BotItemsStore: reopening or adding a 2nd owed comment on a closed owed file-linked item does not bump cleanupFileLinkVersion.
    const itemStore = BotItemsStore.open(':memory:')
    resources.openItemStores.push(itemStore)
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const ownerActor = { kind: 'owner' as const, surface: 'desktop' as const }
    const fileLinkVersion = () =>
      (itemStore as unknown as { cleanupFileLinkVersion: number }).cleanupFileLinkVersion
    const owedFileItem = itemStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Owed file item',
        status: 'working',
        links: [{ kind: 'file', ref: join(pinnedFixture.worktreePath, 'a.ts') }]
      },
      botActor,
      BOT_CLEANUP_IDLE_AT
    )
    itemStore.close(
      owedFileItem.uid,
      'done',
      undefined,
      botActor,
      undefined,
      BOT_CLEANUP_IDLE_AT + 1
    )
    const vAfterClosed = fileLinkVersion()
    itemStore.ownerComment(owedFileItem.uid, 'first owed', ownerActor, [], BOT_CLEANUP_IDLE_AT + 2)
    const vAfterFirstOwed = fileLinkVersion()
    expect(vAfterFirstOwed).toBeGreaterThan(vAfterClosed)
    itemStore.ownerComment(owedFileItem.uid, 'second owed', ownerActor, [], BOT_CLEANUP_IDLE_AT + 3)
    expect(fileLinkVersion()).toBe(vAfterFirstOwed)
    itemStore.ownerStatus(
      { uids: [owedFileItem.uid], to: 'working' },
      ownerActor,
      BOT_CLEANUP_IDLE_AT + 4
    )
    expect(fileLinkVersion()).toBe(vAfterFirstOwed)

    // 5. listAutomationRunsByAutomation caches per immutable array and reflects array replacement.
    const runA = {
      id: 'r-a',
      automationId: 'auto-a',
      runNumber: 1,
      status: 'completed',
      createdAt: 100
    } as unknown as AutomationRun
    const runB = {
      id: 'r-b',
      automationId: 'auto-b',
      runNumber: 1,
      status: 'completed',
      createdAt: 200
    } as unknown as AutomationRun
    const persisted = { automationRuns: [runA] } as unknown as PersistedState
    expect(listAutomationRunsByAutomation(persisted, ['auto-a']).get('auto-a')?.[0]?.id).toBe('r-a')
    persisted.automationRuns = [runA, runB]
    expect(listAutomationRunsByAutomation(persisted, ['auto-b']).get('auto-b')?.[0]?.id).toBe('r-b')
  })
})
