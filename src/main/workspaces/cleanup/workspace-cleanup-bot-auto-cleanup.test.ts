import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import {
  getDefaultWorkspaceCleanupRules,
  normalizeWorkspaceCleanupRules,
  resolveWorkspaceCleanupPolicy
} from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { partialRuntimeStore } from '../../runtime/construction/test-context/runtime-store-partial-fixture'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { updateSettings } from '../../persistence/applying-settings/settings-update'
import { shouldRecordWorkspaceCleanupRun } from './workspace-cleanup-run-summary'
import { WorkspaceCleanupRunner } from './workspace-cleanup-runner'
import {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BotCleanupTestResources,
  evaluateBotCleanupHarness,
  makeBotCleanupGitFixture,
  makeBotCleanupPRInfo,
  makeBotWorktreeSummary,
  seedBotWorkerDispatch
} from './workspace-cleanup-bot-test-fixture'

const resources = new BotCleanupTestResources()

afterEach(() => {
  resources.disposeAll()
})

describe('Option 1: default-ON lossless auto-cleanup for dedicated bot worktrees only', () => {
  it('defaults botWorkspaces ON while keeping all human/general cleanup rules OFF and preserving opt-out', () => {
    const defaults = getDefaultWorkspaceCleanupRules()
    expect(defaults.botWorkspaces.enabled).toBe(true)
    expect(defaults.merged.enabled).toBe(false)
    expect(defaults.unchanged.enabled).toBe(false)
    expect(defaults.inactive.enabled).toBe(false)
    expect(defaults.automationRuns.enabled).toBe(false)
    expect(defaults.orchestrationWorkers.enabled).toBe(false)
    expect(defaults.keepWhen).toBe('any-local-files')

    // Legacy saved settings without botWorkspaces get Option 1 enabled while keeping saved human choices.
    const fromLegacy = normalizeWorkspaceCleanupRules({
      merged: { enabled: false },
      unchanged: { enabled: false, afterDays: 3 },
      inactive: { enabled: false, afterDays: 14, action: 'delete' },
      automationRuns: { enabled: false },
      orchestrationWorkers: { enabled: false },
      keepWhen: 'any-local-files'
    })
    expect(fromLegacy.botWorkspaces.enabled).toBe(true)
    expect(fromLegacy.unchanged.afterDays).toBe(3)

    // Explicit opt-out is preserved across normalization and legacy 5-rule client writes.
    const optedOut = normalizeWorkspaceCleanupRules({
      ...defaults,
      botWorkspaces: { enabled: false }
    })
    expect(optedOut.botWorkspaces.enabled).toBe(false)

    const operations = {
      state: { settings: { workspaceCleanupPolicy: optedOut } },
      scheduleSave: vi.fn(),
      notifySettingsChanged: vi.fn(),
      emitChange: vi.fn()
    }
    const updated = updateSettings(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal settings operations stub.
      operations as unknown as Parameters<typeof updateSettings>[0],
      {
        workspaceCleanupPolicy: {
          merged: { enabled: true },
          unchanged: { enabled: false, afterDays: 1 },
          inactive: { enabled: false, afterDays: 30, action: 'archive' },
          automationRuns: { enabled: false },
          orchestrationWorkers: { enabled: false },
          keepWhen: 'any-local-files'
        } as ReturnType<typeof getDefaultWorkspaceCleanupRules>
      }
    )
    expect(updated.workspaceCleanupPolicy?.merged.enabled).toBe(true)
    expect(updated.workspaceCleanupPolicy?.botWorkspaces.enabled).toBe(false)

    // Per-project off disables botWorkspaces too.
    const projectOff = resolveWorkspaceCleanupPolicy(
      { workspaceCleanupPolicy: defaults },
      { workspaceCleanupPolicy: { mode: 'off' } }
    )
    expect(projectOff.source).toBe('project-off')
    expect(projectOff.rules.botWorkspaces.enabled).toBe(false)
  })

  it('keeps human worktrees unwatched under defaults with zero PR backfill or Git calls', async () => {
    const fixture = makeBotCleanupGitFixture(resources, {
      commitFeature: true,
      mergeIntoMain: true
    })
    const { decided, backfillCalls } = await evaluateBotCleanupHarness({
      fixture,
      summaryOverrides: { bot: undefined }
    })
    expect(decided).toEqual({ action: 'keep', cause: 'rules-off' })
    expect(backfillCalls).toBe(0)
  })

  it('keeps human-started orchestration worker worktrees and bot-handed-over worktrees unwatched under defaults', async () => {
    const fixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-human',
      worktreeId: fixture.worktreeId,
      createdWorktree: true
    })

    const humanWorker = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: { bot: undefined }
    })
    expect(humanWorker.decided).toEqual({ action: 'keep', cause: 'rules-off' })

    const handedOver = await evaluateBotCleanupHarness({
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
          capture: { source: 'bot-hand-over', confidence: 'explicit' }
        }
      }
    })
    expect(handedOver.decided).toEqual({ action: 'keep', cause: 'rules-off' })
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

  it('qualifies landed/merged and closed-PR dedicated bot worker worktrees, and finished bot automation worktrees', async () => {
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
        [`${closedFixture.repo.id}::bot/closed-pr`]: { data: closedPR, fetchedAt: BOT_CLEANUP_NOW }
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

  it('suppresses empty scheduled run history on human-only hosts while still recording explicit runs', async () => {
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
    expect(shouldRecordWorkspaceCleanupRun(emptyRun, true)).toBe(true)
    expect(shouldRecordWorkspaceCleanupRun({ ...emptyRun, trigger: 'run-now' }, false)).toBe(true)

    const fixture = makeBotCleanupGitFixture(resources)
    const historyDir = mkdtempSync(join(tmpdir(), 'orca-cleanup-history-'))
    resources.tempDirs.push(historyDir)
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
      getWorktreePs: async () => ({
        worktrees: [makeBotWorktreeSummary(fixture, { bot: undefined })],
        truncated: false
      }),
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
    expect(notifyFinished).toHaveBeenCalledTimes(1)
  })
})
