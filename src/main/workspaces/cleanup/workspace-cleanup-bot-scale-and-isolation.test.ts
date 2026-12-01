import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { hasOpenPRHold } from './workspace-cleanup-bot-holds'
import { collectOrchestrationPendingQuestionsAndReports } from './workspace-cleanup-bot-orchestration-reports'
import { hasUsageLimitWaitForWorktree } from './workspace-cleanup-bot-runtime-holds'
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

describe('Bot worktree cleanup isolation and bounded query invariants', () => {
  it('holds cold WSL usage-limit waits on Windows-drive checkouts, unmigrated journals, and skips cold reads for host-blocked worktrees', async () => {
    const fixture = makeBotCleanupGitFixture(resources)
    const receivedSignals: (AbortSignal | undefined)[] = []
    const readColdSpy = vi.fn(async (_id: string, opts?: { signal?: AbortSignal }) => {
      receivedSignals.push(opts?.signal)
      return {
        state: 'scheduled' as const,
        resetsAt: BOT_CLEANUP_IDLE_AT + 60_000,
        turnItemId: 't-wsl'
      }
    })
    const stub = makeStructuredHostStub({ readColdUsageLimitContinue: readColdSpy })
    ;(stub.deps.store as Record<string, unknown>).conversationsKeyedBy = (
      _keys: unknown,
      workspaceId: string
    ) =>
      workspaceId === fixture.worktreeId
        ? [
            {
              sessionId: 'sess-wsl-cold',
              location: {
                executionHostId: 'local',
                wslDistro: 'Ubuntu-22.04',
                workspaceId: fixture.worktreeId,
                workspaceKind: 'git-worktree'
              }
            }
          ]
        : []
    structuredHostMock.host = stub
    const controller = new AbortController()
    expect(
      await hasUsageLimitWaitForWorktree({
        summary: makeBotWorktreeSummary(fixture, {
          path: 'C:\\src\\repo-wt',
          bot: 'Eng Bot'
        }),
        dispatchSessions: undefined,
        signal: controller.signal
      })
    ).toBe(true)
    expect(readColdSpy).toHaveBeenCalledTimes(1)
    expect(receivedSignals[0]).toBe(controller.signal)

    // Unmigrated journal fails closed without promoting conversion.
    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-legacy'],
      readColdUsageLimitContinue: async () => 'unmigrated'
    })
    expect(
      await hasUsageLimitWaitForWorktree({
        summary: makeBotWorktreeSummary(fixture, { bot: 'Eng Bot' }),
        dispatchSessions: undefined
      })
    ).toBe(true)

    // Host-blocked worktree (working agent) performs 0 cold usage-limit reads.
    const hostBlockedReadSpy = vi.fn(async () => undefined)
    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-active'],
      readColdUsageLimitContinue: hostBlockedReadSpy
    })
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    seedBotWorkerDispatch(db, { dispatchId: 'd-active', worktreeId: fixture.worktreeId })
    const res = await evaluateBotCleanupHarness({
      fixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        agents: [{ paneKey: 'p1', agent: 'codex', state: 'working' } as never]
      }
    })
    expect(res.verdict.action).toBe('keep')
    expect(hostBlockedReadSpy).toHaveBeenCalledTimes(0)
  })

  it('preserves fail-closed bot holds inside shared folders, blocks unfinished bot automations under general merged, and holds same-number cross-repo reviews without URLs', async () => {
    const mergedRules = { ...getDefaultWorkspaceCleanupRules(), merged: { enabled: true } }

    // 1. Shared-folder bot checkout with corrupt orchestration DB still blocks general merged cleanup.
    const sharedFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    const sharedPr = makeBotCleanupPRInfo({
      number: 501,
      state: 'merged',
      headSha: sharedFixture.headOid,
      url: 'https://github.com/org/app/pull/501'
    })
    const sharedRes = await evaluateBotCleanupHarness({
      fixture: sharedFixture,
      orchestrationDbThrows: true,
      globalRules: mergedRules,
      prCache: {
        [`${sharedFixture.repo.path}::bot/task-1`]: {
          data: sharedPr,
          fetchedAt: BOT_CLEANUP_IDLE_AT
        }
      },
      workspaceLineage: {
        [`worktree:${sharedFixture.worktreeId}`]: {
          childWorkspaceKey: `worktree:${sharedFixture.worktreeId}`,
          parentWorkspaceKey: 'folder:shared-folder',
          createdAt: BOT_CLEANUP_IDLE_AT,
          origin: 'cli',
          capture: { source: 'cwd-context', confidence: 'explicit' }
        }
      },
      summaryOverrides: {
        bot: 'Eng Bot',
        workspaceLineage: { parentWorkspaceKey: 'folder:shared-folder' },
        linkedPR: {
          number: 501,
          state: 'merged',
          title: 'Merged 501',
          url: sharedPr.url,
          checksStatus: 'success'
        }
      }
    })
    expect(sharedRes.verdict).toMatchObject({ action: 'keep', cause: 'open-bot-item' })

    // 2. Unfinished (dispatched) bot automation blocks general merged cleanup even with no live agent row.
    const autoFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    const autoPr = makeBotCleanupPRInfo({
      number: 502,
      state: 'merged',
      headSha: autoFixture.headOid,
      url: 'https://github.com/org/app/pull/502'
    })
    const botAutomation = {
      id: 'auto-unfinished',
      name: 'Nightly Bot',
      enabled: true,
      workspaceMode: 'new',
      bot: { botId: 'bot-1' }
    } as unknown as Automation
    const dispatchedRun = {
      id: 'run-unfinished',
      automationId: 'auto-unfinished',
      status: 'dispatched',
      createdAt: BOT_CLEANUP_IDLE_AT
    } as unknown as AutomationRun
    const autoRes = await evaluateBotCleanupHarness({
      fixture: autoFixture,
      globalRules: mergedRules,
      automations: [botAutomation],
      automationRuns: [dispatchedRun],
      worktreeMeta: {
        automationProvenance: {
          kind: 'created-by-automation',
          automationId: 'auto-unfinished',
          automationRunId: 'run-unfinished',
          automationNameSnapshot: 'Nightly Bot',
          automationRunTitleSnapshot: 'Run 1',
          createdAt: BOT_CLEANUP_IDLE_AT,
          projectId: autoFixture.repo.id,
          executionTargetType: 'local',
          executionTargetId: 'local'
        }
      } as unknown as WorktreeMeta,
      prCache: {
        [`${autoFixture.repo.path}::bot/task-1`]: {
          data: autoPr,
          fetchedAt: BOT_CLEANUP_IDLE_AT
        }
      },
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedPR: {
          number: 502,
          state: 'merged',
          title: 'Merged 502',
          url: autoPr.url,
          checksStatus: 'success'
        }
      }
    })
    expect(autoRes.verdict).toMatchObject({ action: 'keep', cause: 'agent-running' })

    // 3. Same-number cross-repo review without URL (different repoId or missing repoId) stays held.
    const summary = makeBotWorktreeSummary(autoFixture, {
      bot: 'Eng Bot',
      linkedPR: {
        number: 502,
        state: 'merged',
        title: 'Merged 502',
        url: autoPr.url,
        checksStatus: 'success'
      }
    })
    const mergeEvidence = {
      headInDefaultBranch: true,
      aheadOfDefault: 0,
      mergedReview: {
        provider: 'github' as const,
        number: 502,
        containsHead: true
      }
    }
    expect(
      hasOpenPRHold(
        summary,
        mergeEvidence,
        {
          linkedItems: [{ provider: 'github', type: 'pr', number: 502, repoId: 'other-repo' }]
        } as unknown as WorktreeMeta,
        false
      )
    ).toBe(true)
    expect(
      hasOpenPRHold(
        summary,
        mergeEvidence,
        {
          linkedItems: [{ provider: 'github', type: 'pr', number: 502 }]
        } as unknown as WorktreeMeta,
        false
      )
    ).toBe(true)
    expect(
      hasOpenPRHold(
        summary,
        mergeEvidence,
        {
          linkedItems: [{ provider: 'github', type: 'pr', number: 502, repoId: summary.repoId }]
        } as unknown as WorktreeMeta,
        false
      )
    ).toBe(false)
  })

  it('returns exact active/owed bot item matches across dense closed history and dense open history and uses idx_messages_unread_reports', () => {
    const itemStore = BotItemsStore.open(':memory:')
    resources.openItemStores.push(itemStore)
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const wtDir = '/tmp/bot-scale-wt'
    for (let i = 0; i < 300; i += 1) {
      const closed = itemStore.add(
        {
          ownerBotId: 'bot-1',
          chatId: 'chat-1',
          source: { kind: 'home', title: 'Home Chat' },
          title: `Closed ${i}`,
          status: 'working',
          links: [
            { kind: 'dispatch', ref: 'd-hot' },
            { kind: 'file', ref: join(wtDir, `closed-${i}.ts`) }
          ]
        },
        botActor,
        BOT_CLEANUP_IDLE_AT + i
      )
      itemStore.close(closed.uid, 'done', undefined, botActor, undefined, BOT_CLEANUP_IDLE_AT + i)
    }
    const openMatch = itemStore.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Live match',
        status: 'working',
        links: [
          { kind: 'dispatch', ref: 'd-hot' },
          { kind: 'file', ref: join(wtDir, 'live.ts') }
        ]
      },
      botActor,
      BOT_CLEANUP_IDLE_AT + 1000
    )
    expect(itemStore.openItemCleanupRefs({ dispatchRefs: ['d-hot'] }).map((r) => r.uid)).toEqual([
      openMatch.uid
    ])
    expect(itemStore.openItemCleanupRefs({ worktreePaths: [wtDir] }).map((r) => r.uid)).toEqual([
      openMatch.uid
    ])

    // Unread report lockstep skips unread status rows via idx_messages_unread_reports while catching real unread reports.
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    const plan = db.db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, from_handle FROM messages INDEXED BY idx_messages_unread_reports
          WHERE read = 0 AND type IN ('worker_done', 'escalation', 'merge_ready', 'handoff', 'question', 'decision_gate')`
      )
      .all() as { detail: string }[]
    expect(plan.some((row) => row.detail.includes('idx_messages_unread_reports'))).toBe(true)

    const queued = new Set<string>()
    collectOrchestrationPendingQuestionsAndReports({
      db,
      localRows: [{ dispatch_id: 'd-1', run_id: null }],
      remoteRows: [],
      peerRunConversationByRunId: new Map(),
      dispatchesByFromHandle: new Map(),
      pendingQuestionDispatches: new Set(),
      queuedReportDispatches: queued
    })
    expect(queued.size).toBe(0)
  })
})
