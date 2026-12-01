import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeLoadedRepoWorkspaceCleanupPolicy,
  resolveWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { BotItemsStore } from '../../bots/bot-items-store'
import {
  readVerifiedClosedPRAt,
  recordHostPROutcome
} from '../../github/pull-requests/refresh/host-pr-cache-recording'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  buildBotItemHoldIndex,
  hasOpenPRHold,
  isFilePathInsideWorktree
} from './workspace-cleanup-bot-holds'
import { readOrchestrationBotCleanupSnapshot } from './workspace-cleanup-bot-orchestration-snapshot'
import { selectBotPRBackfillIds, wasUnnestedDuringScan } from './workspace-cleanup-bot-provenance'
import { RepoUpdatePersistenceOperations } from '../../persistence/tracking-repos/repo-update-operations'
import {
  listEnabledWorkspaceCleanupRules,
  shouldEvaluateWorkspaceCleanupForRules
} from './workspace-cleanup-enabled-rules'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import {
  BOT_CLEANUP_NOW,
  BotCleanupTestResources,
  evaluateBotCleanupHarness,
  makeBotCleanupGitFixture,
  makeBotCleanupPRInfo,
  makeBotFixture,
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

describe('Option 1 bot worktree auto-cleanup pass-2 regression and perf invariants', () => {
  it('never deletes unmerged bot worktree with idle shell when a general rule is on, and still cleans settled ones under defaults', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    // Unmerged pushed commits + idle terminal (`liveTerminalCount: 1`, `hasAttachedPty: true`) + general `merged` rule ON -> MUST keep!
    const unmergedFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: false
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-idle-unmerged',
      worktreeId: unmergedFixture.worktreeId
    })
    const unmergedRes = await evaluateBotCleanupHarness({
      fixture: unmergedFixture,
      db,
      globalRules: { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } },
      summaryOverrides: {
        bot: 'Eng Bot',
        liveTerminalCount: 1,
        hasAttachedPty: true,
        agents: [{ paneKey: 'p1', agent: 'codex', state: 'done' } as never]
      }
    })
    expect(unmergedRes.decided).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    // Clean, settled bot worktree with an idle terminal under default rules -> still scans Git and deletes cleanly.
    const settledFixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-idle-settled',
      worktreeId: settledFixture.worktreeId
    })
    const settledRes = await evaluateBotCleanupHarness({
      fixture: settledFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        liveTerminalCount: 1,
        hasAttachedPty: true,
        agents: [{ paneKey: 'p1', agent: 'codex', state: 'done' } as never]
      }
    })
    expect(settledRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })
  })

  it('retires bot auto-cleanup when a bot worktree is unnested, preserves project opt-out across downgrade, and holds secondary linkedItems reviews', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    // 1. Unnested bot-created worktree (`bot: undefined`): retired from bot auto-cleanup.
    const unnestedFixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-unnested',
      worktreeId: unnestedFixture.worktreeId
    })
    const unnestedRes = await evaluateBotCleanupHarness({
      fixture: unnestedFixture,
      db,
      summaryOverrides: { bot: undefined }
    })
    expect(unnestedRes.decided).toEqual({ action: 'keep', cause: 'rules-off' })

    // 2. Project custom opt-out survives downgrade to 5-rule build + re-upgrade via `botWorkspaceAutoCleanupOptOut`.
    const legacy5Custom = {
      mode: 'custom',
      rules: {
        merged: { enabled: false },
        unchanged: { enabled: false, afterDays: 1 },
        inactive: { enabled: false, afterDays: 30, action: 'archive' },
        automationRuns: { enabled: false },
        orchestrationWorkers: { enabled: false },
        keepWhen: 'any-local-files'
      }
    }
    const restored = normalizeLoadedRepoWorkspaceCleanupPolicy(legacy5Custom, true)
    expect(restored?.mode === 'custom' && restored.rules.botWorkspaces.enabled).toBe(false)

    // 3. Secondary open PR in `linkedItems` holds even when selected PR #101 is merged.
    const secondaryFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-secondary-pr',
      worktreeId: secondaryFixture.worktreeId
    })
    const mergedPR = makeBotCleanupPRInfo({
      number: 101,
      state: 'merged',
      headSha: secondaryFixture.headOid
    })
    const secondaryRes = await evaluateBotCleanupHarness({
      fixture: secondaryFixture,
      db,
      worktreeMeta: {
        displayName: 'bot-task-1',
        linkedItems: [
          { provider: 'github', type: 'pr', number: 101 },
          { provider: 'github', type: 'pr', number: 202 }
        ]
      } as unknown as WorktreeMeta,
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedPR: {
          number: 101,
          state: 'merged',
          title: 'PR 101',
          url: mergedPR.url,
          checksStatus: 'success'
        }
      },
      prCache: {
        [`${secondaryFixture.repo.id}::bot/task-1`]: { data: mergedPR, fetchedAt: Date.now() }
      }
    })
    expect(secondaryRes.decided).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'bot-workspace'
    })
  })

  it('collapses `..` segments in POSIX, Windows, and WSL file links and indexes hold lookups without quadratic scans', () => {
    expect(isFilePathInsideWorktree('/work/main/../bot-task/report.md', '/work/bot-task')).toBe(
      true
    )
    expect(
      isFilePathInsideWorktree('C:\\work\\main\\..\\bot-task\\a.ts', 'C:\\work\\bot-task')
    ).toBe(true)
    expect(
      isFilePathInsideWorktree(
        '\\\\wsl$\\Ubuntu\\work\\main\\..\\bot-task\\a.ts',
        '\\\\wsl.localhost\\Ubuntu\\work\\bot-task'
      )
    ).toBe(true)

    const items = [
      {
        uid: 'item-1',
        status: 'working' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '/work/main/../bot-task/deep/nested/report.md' }]
      }
    ]
    const index = buildBotItemHoldIndex(items, [
      { worktreeId: 'repo-1::/work/bot-task', path: '/work/bot-task' },
      { worktreeId: 'repo-1::/work/other', path: '/work/other' }
    ])
    expect(index.byWorktreeFile.get('repo-1::/work/bot-task')?.size).toBe(1)
    expect(index.byWorktreeFile.get('repo-1::/work/other')).toBeUndefined()
  })

  it('uses partial/covering SQLite indexes for bot items & orchestration, skips human-only previews, and avoids cache-write churn on unchanged closed PRs', async () => {
    // 1. Bot items openItemCleanupRefs uses idx_items_open + idx_item_events_mail_owed_item (no full table scan).
    const itemStore = BotItemsStore.open(':memory:')
    resources.openItemStores.push(itemStore)
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const created = itemStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Done item',
        status: 'working',
        links: []
      },
      botActor,
      BOT_CLEANUP_NOW
    )
    itemStore.close(created.uid, 'done', 'Finished', botActor, undefined, BOT_CLEANUP_NOW)
    expect(itemStore.openItemCleanupRefs()).toEqual([])

    // 2. Orchestration snapshot queries use indexes on worker_terminal_resources, messages, and deliveries (no full SCAN).
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    const terminalPlan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT origin_dispatch_id FROM worker_terminal_resources WHERE worktree_id IN (SELECT value FROM json_each(?))
         UNION
         SELECT origin_dispatch_id FROM worker_terminal_resources WHERE origin_dispatch_id IN (SELECT value FROM json_each(?))
         UNION
         SELECT origin_dispatch_id FROM worker_terminal_resources WHERE owner_dispatch_id IN (SELECT value FROM json_each(?))`
      )
      .all('["wt-1"]', '["ctx-1"]', '["ctx-1"]') as { detail: string }[]
    expect(
      terminalPlan.every((row) => !row.detail.startsWith('SCAN worker_terminal_resources'))
    ).toBe(true)
    const messagesPlan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT from_handle FROM messages WHERE read = 0 AND from_handle IN (SELECT value FROM json_each(?))`
      )
      .all('["dispatch:ctx-1"]') as { detail: string }[]
    expect(messagesPlan.some((row) => row.detail.includes('idx_messages_unread_from_handle'))).toBe(
      true
    )
    const snap = readOrchestrationBotCleanupSnapshot(
      () => db,
      [makeBotFixture()],
      new Set(['wt-1'])
    )
    expect(snap.readFailed).toBe(false)

    // 3. Unchanged closed PR re-check updates in-memory verifiedClosedAt with ZERO store.setGitHubCache writes.
    const pr = makeBotCleanupPRInfo({ number: 808, state: 'closed', headSha: 'a'.repeat(40) })
    const repo = { id: 'repo-808', path: '/tmp/repo-808' }
    let cache = {
      pr: { 'repo-808::bot/closed': { data: pr, fetchedAt: 1_000 } },
      issue: {}
    }
    const setGitHubCache = vi.fn((next) => {
      cache = next
    })
    recordHostPROutcome({ getGitHubCache: () => cache, setGitHubCache }, repo, 'bot/closed', {
      kind: 'found',
      pr,
      fetchedAt: 500_000
    })
    expect(setGitHubCache).not.toHaveBeenCalled()
    expect(readVerifiedClosedPRAt(repo, 'bot/closed', 808)).toBe(500_000)

    // 4. Human-only preview() skips getWorktreePs entirely when no bots/bot automations/general rules exist.
    const fixture = makeBotCleanupGitFixture(resources)
    const historyDir = mkdtempSync(join(tmpdir(), 'orca-cleanup-preview-'))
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
    const runner = new WorkspaceCleanupRunner({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal runtime double.
      runtime: {
        getWorktreePs,
        getExistingOrchestrationDb: () => null,
        getLocalProvider: () => ({ listProcesses: async () => [] }),
        listTerminals: async () => ({ terminals: [], truncated: false }),
        onClientEvent: () => () => {},
        notifyWorkspaceCleanupRunFinished: vi.fn()
      } as unknown as OrcaRuntimeService,
      store,
      historyDirectory: historyDir
    })
    const defaultPreview = await runner.preview()
    expect(defaultPreview.rows).toEqual([])
    expect(getWorktreePs).not.toHaveBeenCalled()

    // Explicitly previewing a general rule (`merged: true`) DOES evaluate.
    const proposedPreview = await runner.preview({
      ...getDefaultWorkspaceCleanupRules(),
      merged: { enabled: true }
    })
    expect(proposedPreview.rows).toHaveLength(1)
    expect(getWorktreePs).toHaveBeenCalledTimes(1)
  })

  it('handles NFC/UNC path holds, legacy repo opt-out updates, same-number cross-repo PRs, selected PR self-verification, unnest-during-scan, and scoped deliveries', async () => {
    // 1. NFC Unicode, Windows UNC casing, and forward-slash UNC match in buildBotWorktreeFileHoldMap.
    const items = [
      {
        uid: 'i-nfc',
        status: 'working' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '/work/cafe\u0301/report.md' }]
      },
      {
        uid: 'i-unc1',
        status: 'working' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '\\\\server\\share\\bot\\report.md' }]
      },
      {
        uid: 'i-unc2',
        status: 'working' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '//server/share/bot2/report.md' }]
      }
    ]
    const idx = buildBotItemHoldIndex(items, [
      { worktreeId: 'wt-nfc', path: '/work/caf\u00e9' },
      { worktreeId: 'wt-unc1', path: '\\\\SERVER\\Share\\Bot' },
      { worktreeId: 'wt-unc2', path: '\\\\server\\share\\bot2' }
    ])
    expect(idx.byWorktreeFile.get('wt-nfc')?.size).toBe(1)
    expect(idx.byWorktreeFile.get('wt-unc1')?.size).toBe(1)
    expect(idx.byWorktreeFile.get('wt-unc2')?.size).toBe(1)

    // 2. Legacy 5-rule repo update preserves restored opt-out mirror.
    const legacy5 = {
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 1 },
      inactive: { enabled: false, afterDays: 30, action: 'archive' as const },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files' as const
    }
    const repoRow = {
      id: 'r-legacy',
      path: '/tmp/r-legacy',
      displayName: 'r-legacy',
      badgeColor: '#000',
      addedAt: 0,
      workspaceCleanupPolicy: { mode: 'custom' as const, rules: legacy5 as never },
      botWorkspaceAutoCleanupOptOut: true
    }
    const repoOps = new RepoUpdatePersistenceOperations({
      state: {
        repos: [repoRow],
        projectGroups: [],
        worktreeMeta: {},
        settings: { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() } as never
      },
      bumpLocalWorktreeScanGeneration: vi.fn(),
      syncProjectHostSetupCompatibilityState: vi.fn(),
      scheduleSave: vi.fn(),
      hydrateRepo: (r) => r
    })
    const updatedRepo = repoOps.updateRepo(
      { id: 'r-legacy', executionHostId: 'local' },
      {
        workspaceCleanupPolicy: {
          mode: 'custom',
          rules: { ...legacy5, merged: { enabled: true } } as never
        }
      }
    )
    expect(updatedRepo?.workspaceCleanupPolicy?.mode).toBe('custom')
    if (updatedRepo?.workspaceCleanupPolicy?.mode === 'custom') {
      expect(updatedRepo.workspaceCleanupPolicy.rules.merged.enabled).toBe(true)
      expect(updatedRepo.workspaceCleanupPolicy.rules.botWorkspaces.enabled).toBe(false)
    }
    expect(updatedRepo?.botWorkspaceAutoCleanupOptOut).toBe(true)

    // 3. Selected merged PR #101 does NOT block its own pre-Git verification, while same-number acme/two#101 holds!
    const fixture = makeBotCleanupGitFixture(resources)
    const mergedSummary = makeBotWorktreeSummary(fixture, {
      bot: 'Eng Bot',
      linkedPR: {
        number: 101,
        state: 'merged',
        title: 'PR 101',
        url: 'https://github.com/acme/one/pull/101',
        checksStatus: 'success'
      }
    })
    const singleAttachment = {
      displayName: 'bot-task-1',
      linkedItems: [
        {
          provider: 'github' as const,
          type: 'pr' as const,
          number: 101,
          url: 'https://github.com/acme/one/pull/101'
        }
      ]
    } as unknown as WorktreeMeta
    expect(hasOpenPRHold(mergedSummary, undefined, singleAttachment, false)).toBe(false)

    const crossRepoSameNumber = {
      displayName: 'bot-task-1',
      linkedItems: [
        {
          provider: 'github' as const,
          type: 'pr' as const,
          number: 101,
          url: 'https://github.com/acme/one/pull/101'
        },
        {
          provider: 'github' as const,
          type: 'pr' as const,
          number: 101,
          url: 'https://github.com/acme/two/pull/101'
        }
      ]
    } as unknown as WorktreeMeta
    expect(
      hasOpenPRHold(
        mergedSummary,
        {
          headInDefaultBranch: true,
          aheadOfDefault: 0,
          mergedReview: { number: 101, provider: 'github', containsHead: true }
        },
        crossRepoSameNumber,
        false
      )
    ).toBe(true)

    // 4. Unnest during async scan is caught by live lineage comparison.
    const wtKey = `worktree:${fixture.worktreeId}` as const
    expect(
      wasUnnestedDuringScan(
        fixture.worktreeId,
        {
          [wtKey]: {
            childWorkspaceKey: wtKey,
            parentWorkspaceKey: 'folder:folder-bot-home',
            origin: 'orchestration',
            createdAt: 1,
            capture: { source: 'orchestration-context', confidence: 'explicit' }
          }
        },
        {}
      )
    ).toBe(true)

    // 5. Deliveries outstanding query uses run-scoped partial index idx_deliveries_run_outstanding.
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    const deliveriesPlan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT message_ids FROM deliveries
          WHERE status = 'outstanding' AND run_id IN (SELECT value FROM json_each(?))`
      )
      .all('["run-1"]') as { detail: string }[]
    expect(
      deliveriesPlan.some((row) => row.detail.includes('idx_deliveries_run_outstanding'))
    ).toBe(true)
  })

  it('protects unique ignored .log files, fails closed before chat-host install, catches WSL drvfs and mid-await unnest, preserves coordinator-branch merge proof, advances PR backfill cursor, and scopes bot-item queries', async () => {
    // 1. Unique ignored .log file in a clean settled bot worktree is held by lossless bot cleanup.
    const logFixture = makeBotCleanupGitFixture(resources)
    writeFileSync(join(logFixture.repo.path, '.git', 'info', 'exclude'), '*.log\n')
    writeFileSync(join(logFixture.worktreePath, 'research.log'), 'unique bot findings\n')
    const logDb = new OrchestrationDb(':memory:')
    resources.openDbs.push(logDb)
    seedBotWorkerDispatch(logDb, { dispatchId: 'd-log', worktreeId: logFixture.worktreeId })
    structuredHostMock.host = makeStructuredHostStub()
    const logRes = await evaluateBotCleanupHarness({
      fixture: logFixture,
      db: logDb,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(logRes.verdict.action).toBe('keep')
    expect(logRes.workspace.input.blockers).toContain('ignored-files')

    // 2. Absent chat host fails closed without installing; cold unattached wait (11 min past reset) under priorWorktreeIds holds.
    const hostFixture = makeBotCleanupGitFixture(resources)
    const botAuto = {
      id: 'auto-lazy',
      name: 'Lazy Bot Auto',
      enabled: true,
      workspaceMode: 'new' as const,
      bot: { botId: 'bot-1' }
    } as never
    const botAutoRun = {
      id: 'run-lazy',
      automationId: 'auto-lazy',
      status: 'completed' as const
    } as never
    const metaBase = (name: string, extra: Partial<WorktreeMeta> = {}): WorktreeMeta => ({
      displayName: name,
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      createdAt: 1,
      lastActivityAt: 1,
      ...extra
    })
    const botAutoMeta = metaBase('auto-lazy', {
      automationProvenance: {
        kind: 'created-by-automation',
        origin: 'daemon',
        executionTargetType: 'local',
        executionTargetId: 'local',
        automationId: 'auto-lazy',
        automationRunId: 'run-lazy',
        createdAt: 1
      } as never
    })
    structuredHostMock.host = null
    let installCalls = 0
    const noHostRes = await evaluateBotCleanupHarness({
      fixture: hostFixture,
      automations: [botAuto],
      automationRuns: [botAutoRun],
      worktreeMeta: botAutoMeta,
      summaryOverrides: { bot: 'Eng Bot' },
      skipDefaultStructuredHost: true,
      ensureStructuredAgentSessionHost: async () => {
        installCalls += 1
      }
    })
    expect(installCalls).toBe(0)
    expect(noHostRes.verdict.action).toBe('keep')
    expect(noHostRes.workspace.input.blockers).toContain('usage-limit-waiting')

    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionsById: { 'prior-wt-id': ['sess-cold-wait'] },
      readUsageLimitContinue: async () => undefined,
      readColdUsageLimitContinue: async (id) =>
        id === 'sess-cold-wait'
          ? { state: 'scheduled', resetsAt: BOT_CLEANUP_NOW - 11 * 60_000 }
          : undefined
    })
    const coldWaitRes = await evaluateBotCleanupHarness({
      fixture: hostFixture,
      automations: [botAuto],
      automationRuns: [botAutoRun],
      worktreeMeta: botAutoMeta,
      summaryOverrides: { bot: 'Eng Bot', priorWorktreeIds: ['prior-wt-id'] }
    })
    expect(coldWaitRes.verdict.action).toBe('keep')
    expect(coldWaitRes.workspace.input.blockers).toContain('usage-limit-waiting')

    // 3. Equivalent WSL drvfs (both directions) & Windows namespace paths match open-item file holds.
    const drvfsItems = [
      {
        uid: 'i-wsl-unc',
        status: 'needs_you' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '\\\\wsl$\\Ubuntu\\mnt\\c\\work\\task\\report.md' }]
      },
      {
        uid: 'i-wsl-posix',
        status: 'needs_you' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: '/mnt/c/work/task/notes.md' }]
      },
      {
        uid: 'i-win-drive',
        status: 'needs_you' as const,
        hasOwedMail: false,
        links: [{ kind: 'file' as const, ref: 'C:\\Work\\Task\\summary.md' }]
      }
    ]
    const drvfsIdx = buildBotItemHoldIndex(drvfsItems, [
      { worktreeId: 'wt-drvfs', path: '\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Work\\Task' },
      { worktreeId: 'wt-posix-drvfs', path: '/mnt/c/work/task' }
    ])
    expect(drvfsIdx.byWorktreeFile.get('wt-drvfs')?.size).toBe(3)
    expect(drvfsIdx.byWorktreeFile.get('wt-posix-drvfs')?.size).toBe(3)
    expect(isFilePathInsideWorktree('\\\\?\\C:\\Work\\Task\\report.md', 'C:\\Work\\Task')).toBe(
      true
    )
    expect(
      isFilePathInsideWorktree('\\\\?\\UNC\\server\\share\\task\\r.md', '\\\\server\\share\\task')
    ).toBe(true)

    // 4. Unnest during openItemCleanupRefs() await holds the settled bot worktree.
    const unnestFixture = makeBotCleanupGitFixture(resources)
    const unnestDb = new OrchestrationDb(':memory:')
    resources.openDbs.push(unnestDb)
    seedBotWorkerDispatch(unnestDb, {
      dispatchId: 'd-unnest',
      worktreeId: unnestFixture.worktreeId
    })
    structuredHostMock.host = makeStructuredHostStub()
    const wtKey = `worktree:${unnestFixture.worktreeId}` as const
    const liveLineage: Record<
      string,
      {
        childWorkspaceKey: typeof wtKey
        parentWorkspaceKey: 'folder:folder-bot-home'
        origin: 'orchestration'
        createdAt: number
        capture: { source: 'orchestration-context'; confidence: 'explicit' }
      }
    > = {
      [wtKey]: {
        childWorkspaceKey: wtKey,
        parentWorkspaceKey: 'folder:folder-bot-home',
        origin: 'orchestration',
        createdAt: 1,
        capture: { source: 'orchestration-context', confidence: 'explicit' }
      }
    }
    let itemReads = 0
    const unnestRes = await evaluateBotCleanupHarness({
      fixture: unnestFixture,
      db: unnestDb,
      summaryOverrides: { bot: 'Eng Bot' },
      workspaceLineage: liveLineage,
      onOpenItemCleanupRefs: () => {
        itemReads += 1
        if (itemReads >= 2) {
          delete liveLineage[wtKey]
        }
      }
    })
    expect(unnestRes.verdict.action).toBe('keep')

    // 5. Default rules (orchestrationWorkers OFF) still compute headInCoordinatorBranch for released bot workers.
    const coordFixture = makeBotCleanupGitFixture(resources)
    const coordPathRaw = join(coordFixture.repo.path, '..', 'coord-wt')
    execFileSync('git', ['worktree', 'add', '-b', 'coord/branch', coordPathRaw, 'main'], {
      cwd: coordFixture.repo.path,
      stdio: 'ignore'
    })
    const coordPath = realpathSync(coordPathRaw)
    writeFileSync(join(coordFixture.worktreePath, 'worker.txt'), 'landed in coord\n')
    execFileSync('git', ['add', 'worker.txt'], { cwd: coordFixture.worktreePath, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'worker change'], {
      cwd: coordFixture.worktreePath,
      stdio: 'ignore'
    })
    execFileSync('git', ['merge', '--ff-only', 'bot/task-1'], { cwd: coordPath, stdio: 'ignore' })
    const coordId = `${coordFixture.repo.id}::${coordPath}`
    const coordDb = new OrchestrationDb(':memory:')
    resources.openDbs.push(coordDb)
    seedBotWorkerDispatch(coordDb, { dispatchId: 'd-coord', worktreeId: coordFixture.worktreeId })
    structuredHostMock.host = makeStructuredHostStub()
    const coordRes = await evaluateBotCleanupHarness({
      fixture: coordFixture,
      db: coordDb,
      summaryOverrides: { bot: 'Eng Bot' },
      worktreeMetaById: {
        [coordFixture.worktreeId]: metaBase('worker', { instanceId: 'inst-worker' }),
        [coordId]: metaBase('coord', { instanceId: 'inst-coord' })
      },
      worktreeLineage: {
        [coordFixture.worktreeId]: {
          worktreeId: coordFixture.worktreeId,
          worktreeInstanceId: 'inst-worker',
          parentWorktreeId: coordId,
          parentWorktreeInstanceId: 'inst-coord',
          origin: 'orchestration',
          capture: { source: 'orchestration-context', confidence: 'explicit' },
          createdAt: 1
        }
      }
    })
    expect(coordRes.workspace.input.git.merge?.headInCoordinatorBranch).toBe(true)
    expect(coordRes.verdict.action).toBe('delete')

    // 6. selectBotPRBackfillIds excludes merged PRs and rotates cursor across open + stale closed PRs without starvation.
    const cursorStore = partialRuntimeStore({
      getGitHubCache: () => ({ pr: {}, issue: {} })
    })
    const cursorRepo = coordFixture.repo
    const defaultPolicy = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() },
      cursorRepo
    )
    const cursorSummaries = [
      ...Array.from({ length: 16 }, (_, i) =>
        makeBotWorktreeSummary(coordFixture, {
          worktreeId: `repo::/wt/a-merged-${String(i).padStart(2, '0')}`,
          branch: `bot/merged-${i}`,
          linkedPR: {
            number: 100 + i,
            state: 'merged',
            title: `Merged ${i}`,
            url: `https://github.com/org/app/pull/${100 + i}`,
            checksStatus: 'success'
          }
        })
      ),
      ...Array.from({ length: 16 }, (_, i) =>
        makeBotWorktreeSummary(coordFixture, {
          worktreeId: `repo::/wt/b-open-${String(i).padStart(2, '0')}`,
          branch: `bot/open-${i}`,
          linkedPR: {
            number: 200 + i,
            state: 'open',
            title: `Open ${i}`,
            url: `https://github.com/org/app/pull/${200 + i}`,
            checksStatus: 'pending'
          }
        })
      ),
      makeBotWorktreeSummary(coordFixture, {
        worktreeId: 'repo::/wt/z-stale-closed',
        branch: 'bot/stale-closed',
        linkedPR: {
          number: 999,
          state: 'closed',
          title: 'Stale Closed',
          url: 'https://github.com/org/app/pull/999',
          checksStatus: 'success'
        }
      })
    ]
    const batch1 = selectBotPRBackfillIds({
      summaries: cursorSummaries,
      policies: new Map([[cursorRepo.id, defaultPolicy]]),
      repos: new Map([[cursorRepo.id, cursorRepo]]),
      store: cursorStore,
      isEligibleForPRBackfill: () => true,
      localFolderKeyOf: () => null,
      siblingsOf: () => []
    })
    expect(batch1.some((id) => id.includes('merged'))).toBe(false)
    expect(batch1).toHaveLength(16)
    const batch2 = selectBotPRBackfillIds({
      summaries: cursorSummaries,
      policies: new Map([[cursorRepo.id, defaultPolicy]]),
      repos: new Map([[cursorRepo.id, cursorRepo]]),
      store: cursorStore,
      isEligibleForPRBackfill: () => true,
      localFolderKeyOf: () => null,
      siblingsOf: () => []
    })
    expect(batch2).toContain('repo::/wt/z-stale-closed')

    // 7. Targeted openItemCleanupRefs(filter) matches zero-padded PRs (#0777), skips unrelated title edits, and skips unused-bot inventory & keepWhen churn.
    const targetedStore = BotItemsStore.open(':memory:')
    resources.openItemStores.push(targetedStore)
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const addTargeted = (
      title: string,
      links: { kind: 'dispatch' | 'url' | 'pr' | 'file'; ref: string }[]
    ) =>
      targetedStore.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: 'Home Chat' },
          title,
          status: 'working',
          links
        },
        botActor,
        BOT_CLEANUP_NOW
      )
    let unrelatedUid = ''
    for (let i = 0; i < 100; i++) {
      unrelatedUid = addTargeted(`Unrelated ${i}`, [{ kind: 'dispatch', ref: `d-${i}` }]).uid
    }
    const matchedUrlItem = addTargeted('Target URL item', [
      { kind: 'url', ref: 'https://github.com/Acme/App/pull/0777/files' }
    ])
    const matchedPaddedPr = addTargeted('Target padded PR', [{ kind: 'pr', ref: 'acme/app#0777' }])
    const targetedRefs = targetedStore.openItemCleanupRefs({
      dispatchRefs: ['d-none'],
      prNumbers: [777],
      worktreePaths: ['/work/wt-clean']
    })
    expect(targetedRefs.map((r) => r.uid).sort()).toEqual(
      [matchedUrlItem.uid, matchedPaddedPr.uid].sort()
    )
    targetedStore.set(unrelatedUid, { title: 'Edited unrelated title' }, botActor, BOT_CLEANUP_NOW)
    expect(targetedStore.openItemCleanupRefs({ worktreePaths: ['/work/wt-clean'] })).toEqual([])
    const lateFileItem = addTargeted('Late file hold', [
      { kind: 'file', ref: '/work/wt-clean/out.md' }
    ])
    expect(
      targetedStore.openItemCleanupRefs({ worktreePaths: ['/work/wt-clean'] }).map((r) => r.uid)
    ).toEqual([lateFileItem.uid])

    // Unused bot (0 lineage edges under bot home) skips evaluation; keepWhen change does not alter bot-only rule signature.
    const unusedBotStore = partialRuntimeStore({
      getRepos: () => [cursorRepo],
      getBots: () => [makeBotFixture()],
      getAllWorkspaceLineage: () => ({}),
      getAllCrossStoreWorkspaceLineage: () => ({}),
      getSettings: () => ({ workspaceCleanupPolicy: getDefaultWorkspaceCleanupRules() })
    })
    expect(shouldEvaluateWorkspaceCleanupForRules(unusedBotStore)).toBe(false)
    const sigAny = listEnabledWorkspaceCleanupRules(unusedBotStore)
    const uncommittedStore = partialRuntimeStore({
      getRepos: () => [cursorRepo],
      getSettings: () => ({
        workspaceCleanupPolicy: { ...getDefaultWorkspaceCleanupRules(), keepWhen: 'uncommitted' }
      })
    })
    expect([...listEnabledWorkspaceCleanupRules(uncommittedStore)]).toEqual([...sigAny])
  })
})
