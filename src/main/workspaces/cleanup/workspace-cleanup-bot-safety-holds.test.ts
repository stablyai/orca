import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { UNCACHED_LINKED_PR_STATE } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { getDefaultWorkspaceCleanupRules } from '../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { BotItemsStore } from '../../bots/bot-items-store'
import { HOST_PR_CACHE_FRESHNESS_TTL_MS } from '../../github/pull-requests/refresh/host-pr-cache-recording'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { isFilePathInsideWorktree } from './workspace-cleanup-bot-holds'
import {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BotCleanupTestResources,
  evaluateBotCleanupHarness,
  makeBotCleanupGitFixture,
  makeBotCleanupPRInfo,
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

describe('Option 1 bot worktree auto-cleanup safety holds', () => {
  it('holds uncommitted edits, ignored local files (even when keepWhen=uncommitted), dirty editor buffers, and unpushed commits', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    const dirtyFixture = makeBotCleanupGitFixture(resources, { dirtyTracked: true })
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-dirty', worktreeId: dirtyFixture.worktreeId })
    const dirtyRes = await evaluateBotCleanupHarness({
      fixture: dirtyFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(dirtyRes.decided).toEqual({
      action: 'keep',
      cause: 'uncommitted-changes',
      reason: 'bot-workspace'
    })

    // Strictly lossless: ignored local file (.env) stays protected even if user set keepWhen='uncommitted'.
    const envFixture = makeBotCleanupGitFixture(resources, { ignoredEnvFile: true })
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-env', worktreeId: envFixture.worktreeId })
    const envRes = await evaluateBotCleanupHarness({
      fixture: envFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' },
      globalRules: { ...getDefaultWorkspaceCleanupRules(), keepWhen: 'uncommitted' }
    })
    expect(envRes.decided).toEqual({
      action: 'keep',
      cause: 'ignored-files',
      reason: 'bot-workspace'
    })

    const editorFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-editor', worktreeId: editorFixture.worktreeId })
    const editorRes = await evaluateBotCleanupHarness({
      fixture: editorFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' },
      unsavedEditorIds: [editorFixture.worktreeId]
    })
    expect(editorRes.decided).toEqual({
      action: 'keep',
      cause: 'unsaved-editor-changes',
      reason: 'bot-workspace'
    })
    // Dirty editor skips Git scan on bot-only defaults.
    expect(editorRes.workspace.input.git.checkedAt).toBeNull()

    const unpushedFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: false
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-unpushed',
      worktreeId: unpushedFixture.worktreeId
    })
    const unpushedRes = await evaluateBotCleanupHarness({
      fixture: unpushedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(unpushedRes.decided.action).toBe('keep')
    expect(unpushedRes.workspace.input.blockers).toContain('unpushed-commits')
  })

  it('holds active, paused, live-agent, and in-memory or persisted usage-limit-waiting workers (and paused workers on finished automations)', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    // Live agent skips Git scan completely while staying kept.
    const liveAgentFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-live-agent',
      worktreeId: liveAgentFixture.worktreeId
    })
    const liveAgentRes = await evaluateBotCleanupHarness({
      fixture: liveAgentFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        agents: [{ paneKey: 'p1', agent: 'codex', state: 'working' } as never]
      }
    })
    expect(liveAgentRes.decided.action).toBe('keep')
    expect(liveAgentRes.workspace.input.git.checkedAt).toBeNull()

    // Active worker.
    const activeFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-active',
      worktreeId: activeFixture.worktreeId,
      workerState: 'ready',
      dispatchStatus: 'dispatched',
      releaseState: 'not_requested'
    })
    const activeRes = await evaluateBotCleanupHarness({
      fixture: activeFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(activeRes.decided).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    // Paused / user-kept worker on a finished bot automation MUST still be held.
    const autoPausedFixture = makeBotCleanupGitFixture(resources, { commitFeature: false })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-auto-paused',
      worktreeId: autoPausedFixture.worktreeId,
      workerState: 'stopped',
      dispatchStatus: 'completed',
      releaseState: 'retained',
      retainedReason: 'user_kept'
    })
    const autoPausedRes = await evaluateBotCleanupHarness({
      fixture: autoPausedFixture,
      db,
      automations: [
        {
          id: 'auto-p',
          name: 'Bot auto',
          enabled: true,
          workspaceMode: 'new_per_run',
          workspaceId: null,
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
        } as unknown as Automation
      ],
      automationRuns: [
        {
          id: 'run-p',
          automationId: 'auto-p',
          status: 'completed',
          terminalPtyId: null
        } as unknown as AutomationRun
      ],
      worktreeMeta: {
        displayName: 'auto-p',
        automationProvenance: {
          kind: 'created-by-automation',
          automationId: 'auto-p',
          automationRunId: 'run-p',
          automationNameSnapshot: 'Bot auto',
          automationRunTitleSnapshot: 'Bot auto',
          executionTargetType: 'local',
          executionTargetId: 'local',
          projectId: autoPausedFixture.repo.id,
          createdAt: BOT_CLEANUP_IDLE_AT
        }
      } as unknown as WorktreeMeta,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(autoPausedRes.decided).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    // Persisted usage-limit wait (readStatusSummary is undefined after restart, readUsageLimitContinue has scheduled wait).
    const limitFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-limit',
      worktreeId: limitFixture.worktreeId,
      assigneeSessionId: 'sess-limit-1'
    })
    structuredHostMock.host = makeStructuredHostStub({
      workspaceSessionIds: ['sess-limit-1'],
      readStatusSummary: () => undefined,
      readUsageLimitContinue: async (sessionId) =>
        sessionId === 'sess-limit-1'
          ? {
              state: 'scheduled',
              resetsAt: BOT_CLEANUP_NOW + 3_600_000,
              continueAt: BOT_CLEANUP_NOW + 3_600_000
            }
          : undefined
    })
    const limitRes = await evaluateBotCleanupHarness({
      fixture: limitFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(limitRes.decided).toEqual({
      action: 'keep',
      cause: 'usage-limit-waiting',
      reason: 'bot-workspace'
    })
  })

  it('holds open/draft/uncached PRs, stale closed PRs, open GitLab MRs (even when merged into main), and unmerged pushed bot automations', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    // 1. Open PR.
    const openPrFixture = makeBotCleanupGitFixture(resources, { branch: 'bot/open-pr' })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-open-pr',
      worktreeId: openPrFixture.worktreeId
    })
    const openPR = makeBotCleanupPRInfo({
      number: 303,
      state: 'open',
      headSha: openPrFixture.headOid
    })
    const openRes = await evaluateBotCleanupHarness({
      fixture: openPrFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/open-pr',
        linkedPR: {
          number: 303,
          state: 'open',
          title: 'Open PR',
          url: openPR.url,
          checksStatus: 'pending'
        }
      },
      prCache: {
        [`${openPrFixture.repo.id}::bot/open-pr`]: { data: openPR, fetchedAt: Date.now() }
      }
    })
    expect(openRes.decided).toEqual({ action: 'keep', cause: 'open-pr', reason: 'bot-workspace' })

    // 2. Uncached linked PR fails closed.
    const uncachedFixture = makeBotCleanupGitFixture(resources, { branch: 'bot/uncached-pr' })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-uncached-pr',
      worktreeId: uncachedFixture.worktreeId
    })
    const uncachedRes = await evaluateBotCleanupHarness({
      fixture: uncachedFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/uncached-pr',
        linkedPR: { number: 404, state: UNCACHED_LINKED_PR_STATE }
      }
    })
    expect(uncachedRes.decided).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'bot-workspace'
    })

    // 3. Stale closed PR cache (backfill failed/timed out; PR may have reopened) fails closed as open-pr.
    const staleClosedFixture = makeBotCleanupGitFixture(resources, {
      branch: 'bot/stale-closed',
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: false
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-stale-closed',
      worktreeId: staleClosedFixture.worktreeId
    })
    const staleClosedPR = makeBotCleanupPRInfo({
      number: 505,
      state: 'closed',
      headSha: staleClosedFixture.headOid
    })
    const staleClosedRes = await evaluateBotCleanupHarness({
      fixture: staleClosedFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/stale-closed',
        linkedPR: {
          number: 505,
          state: 'closed',
          title: 'Bot PR',
          url: staleClosedPR.url,
          checksStatus: 'success'
        }
      },
      prCache: {
        [`${staleClosedFixture.repo.id}::bot/stale-closed`]: {
          data: staleClosedPR,
          fetchedAt: Date.now() - HOST_PR_CACHE_FRESHNESS_TTL_MS - 60_000
        }
      }
    })
    expect(staleClosedRes.decided).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'bot-workspace'
    })

    // 4. Open GitLab MR stays held even when HEAD landed in main.
    const gitlabFixture = makeBotCleanupGitFixture(resources, {
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-gitlab',
      worktreeId: gitlabFixture.worktreeId
    })
    const gitlabRes = await evaluateBotCleanupHarness({
      fixture: gitlabFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        linkedGitLabMR: {
          iid: 12,
          state: 'opened',
          title: 'MR',
          url: 'https://gitlab.com/a/b/-/merge_requests/12'
        } as never
      }
    })
    expect(gitlabRes.decided).toEqual({
      action: 'keep',
      cause: 'open-pr',
      reason: 'bot-workspace'
    })

    // 5. Finished bot automation with clean pushed commits not merged/closed (e.g., unlinked open PR) stays kept.
    const pushedAutoFixture = makeBotCleanupGitFixture(resources, {
      branch: 'auto-pushed',
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: false
    })
    const pushedAutoRes = await evaluateBotCleanupHarness({
      fixture: pushedAutoFixture,
      automations: [
        {
          id: 'auto-pushed',
          name: 'Bot auto',
          enabled: true,
          workspaceMode: 'new_per_run',
          workspaceId: null,
          bot: { botId: 'bot-1', runsIn: 'new', resultsTo: 'chat' }
        } as unknown as Automation
      ],
      automationRuns: [
        {
          id: 'run-pushed',
          automationId: 'auto-pushed',
          status: 'completed',
          terminalPtyId: null
        } as unknown as AutomationRun
      ],
      worktreeMeta: {
        displayName: 'auto-pushed',
        automationProvenance: {
          kind: 'created-by-automation',
          automationId: 'auto-pushed',
          automationRunId: 'run-pushed',
          automationNameSnapshot: 'Bot auto',
          automationRunTitleSnapshot: 'Bot auto',
          executionTargetType: 'local',
          executionTargetId: 'local',
          projectId: pushedAutoFixture.repo.id,
          createdAt: BOT_CLEANUP_IDLE_AT
        }
      } as unknown as WorktreeMeta,
      summaryOverrides: { bot: 'Eng Bot', branch: 'auto-pushed' }
    })
    expect(pushedAutoRes.decided).toEqual({ action: 'keep', cause: 'no-rule-matched' })
  })

  it('holds bot worktrees referenced by open items (dispatch, canonical owner/repo#N PR, URL PR, and WSL/cross-platform files), unanswered questions, or queued reports', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    const items = BotItemsStore.open(':memory:')
    resources.openItemStores.push(items)

    // Cross-platform & WSL path containment unit invariants.
    expect(
      isFilePathInsideWorktree(
        '\\\\wsl$\\Ubuntu\\home\\dev\\wt\\src\\a.ts',
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt'
      )
    ).toBe(true)
    expect(
      isFilePathInsideWorktree('/home/dev/wt/src/a.ts', '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt')
    ).toBe(true)
    expect(
      isFilePathInsideWorktree(
        '\\\\wsl$\\Debian\\home\\dev\\wt\\src\\a.ts',
        '\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt'
      )
    ).toBe(false)
    expect(isFilePathInsideWorktree('a.ts', '/Users/dev/wt')).toBe(false)

    // 1. Canonical `owner/repo#N` PR link on an open bot item holds a merged bot worktree.
    const prItemFixture = makeBotCleanupGitFixture(resources, {
      branch: 'bot/pr-item',
      withRemote: true,
      commitFeature: true,
      pushFeature: true,
      mergeIntoMain: true
    })
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-pr-item',
      worktreeId: prItemFixture.worktreeId
    })
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const otherChatActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-2' }
    const prItem = items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Ship PR 777',
        status: 'working',
        links: [{ kind: 'pr', ref: 'org/app#777' }]
      },
      botActor,
      BOT_CLEANUP_NOW
    )
    items.set(
      prItem.uid,
      { status: 'needs_you', comment: 'Ready to ship?' },
      botActor,
      BOT_CLEANUP_NOW
    )
    const prItemRes = await evaluateBotCleanupHarness({
      fixture: prItemFixture,
      db,
      itemStore: items,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/pr-item',
        linkedPR: {
          number: 777,
          state: 'merged',
          title: 'PR 777',
          url: 'https://github.com/org/app/pull/777',
          checksStatus: 'success'
        }
      }
    })
    expect(prItemRes.decided).toEqual({
      action: 'keep',
      cause: 'unanswered-question',
      reason: 'bot-workspace'
    })
    items.close(prItem.uid, 'done', 'Done', botActor, undefined, BOT_CLEANUP_NOW)

    // 2. `kind: 'url'` PR link on an open bot item also holds.
    const urlItem = items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Track URL PR',
        status: 'working',
        links: [{ kind: 'url', ref: 'https://github.com/org/app/pull/777' }]
      },
      botActor,
      BOT_CLEANUP_NOW
    )
    const urlItemRes = await evaluateBotCleanupHarness({
      fixture: prItemFixture,
      db,
      itemStore: items,
      summaryOverrides: {
        bot: 'Eng Bot',
        branch: 'bot/pr-item',
        linkedPR: {
          number: 777,
          state: 'merged',
          title: 'PR 777',
          url: 'https://github.com/org/app/pull/777',
          checksStatus: 'success'
        }
      }
    })
    expect(urlItemRes.decided).toEqual({
      action: 'keep',
      cause: 'open-bot-item',
      reason: 'bot-workspace'
    })
    items.close(urlItem.uid, 'done', 'Done', botActor, undefined, BOT_CLEANUP_NOW)

    // 3. Dispatch-linked item: open -> needs_you -> closed with owed mail -> delivered -> delete.
    const itemFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-item', worktreeId: itemFixture.worktreeId })
    const added = items.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: 'Home Chat' },
        title: 'Investigate bug',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'ctx-item' }]
      },
      botActor,
      BOT_CLEANUP_NOW
    )
    const openItemRes = await evaluateBotCleanupHarness({
      fixture: itemFixture,
      db,
      itemStore: items,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(openItemRes.decided).toEqual({
      action: 'keep',
      cause: 'open-bot-item',
      reason: 'bot-workspace'
    })

    items.close(added.uid, 'done', 'All set', otherChatActor, undefined, BOT_CLEANUP_NOW)
    const owedMail = items.owedMail(0)
    expect(owedMail.mails.length).toBeGreaterThan(0)
    const owedRes = await evaluateBotCleanupHarness({
      fixture: itemFixture,
      db,
      itemStore: items,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(owedRes.decided).toEqual({
      action: 'keep',
      cause: 'queued-report',
      reason: 'bot-workspace'
    })
    items.markMailSent(owedMail.mails.flatMap((m) => m.changes.map((c) => c.event.id)))
    const doneRes = await evaluateBotCleanupHarness({
      fixture: itemFixture,
      db,
      itemStore: items,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(doneRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })

    // 4. Pending orchestration question & unread worker_done report.
    const qFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-question', worktreeId: qFixture.worktreeId })
    db.db
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
         VALUES ('msg-q-1', 'run-1', 'ctx-question', 'term-1', 'pending')`
      )
      .run()
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: qFixture,
          db,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'unanswered-question', reason: 'bot-workspace' })

    const reportFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-report', worktreeId: reportFixture.worktreeId })
    db.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read)
         VALUES ('msg-done-1', 'run-1', 'dispatch:ctx-report', 'coord-1', 'Done', 'Summary', 'worker_done', 0)`
      )
      .run()
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: reportFixture,
          db,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'queued-report', reason: 'bot-workspace' })

    db.db.prepare("UPDATE messages SET read = 1 WHERE id = 'msg-done-1'").run()
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: reportFixture,
          db,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'delete', reason: 'bot-workspace' })
  })

  it('holds shared/recurring folder workspaces, recurring automation targets, and reused worktrees', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    const recurringFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-recurring',
      worktreeId: recurringFixture.worktreeId
    })
    const recurringAuto = {
      id: 'auto-recurring',
      name: 'Nightly reuse',
      enabled: true,
      workspaceMode: 'existing',
      workspaceId: recurringFixture.worktreeId
    } as unknown as Automation
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: recurringFixture,
          db,
          automations: [recurringAuto],
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'recurring-automation-target', reason: 'bot-workspace' })

    const sharedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-shared', worktreeId: sharedFixture.worktreeId })
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: sharedFixture,
          db,
          summaryOverrides: {
            bot: 'Eng Bot',
            workspaceLineage: { parentWorkspaceKey: 'folder:shared-project-folder' }
          }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    const reusedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-reused',
      worktreeId: reusedFixture.worktreeId,
      createdWorktree: false
    })
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: reusedFixture,
          db,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'rules-off' })
  })

  it('fails closed for unverified cross-host ownership, corrupt orchestration DB, and unreadable bot items store', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    const crossStoreFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-cross-store',
      worktreeId: crossStoreFixture.worktreeId
    })
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: crossStoreFixture,
          db,
          summaryOverrides: {
            bot: 'Eng Bot',
            crossStoreParent: {
              childWorkspaceKey: `worktree:${crossStoreFixture.worktreeId}`,
              childInstanceId: 'child-inst-1',
              parent: {
                installationId: 'remote-mac',
                workspaceKey: 'folder:bot-home',
                instanceId: 'i1'
              },
              createdAt: 1,
              origin: 'orchestration',
              capture: { source: 'orchestration-context', confidence: 'explicit' }
            }
          }
        })
      ).decided
    ).toEqual({
      action: 'keep',
      cause: 'unverified-cross-host-ownership',
      reason: 'bot-workspace'
    })

    const federatedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-federated',
      worktreeId: federatedFixture.worktreeId,
      remoteAttachment: true
    })
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: federatedFixture,
          db,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({
      action: 'keep',
      cause: 'unverified-cross-host-ownership',
      reason: 'bot-workspace'
    })

    const clientAutoFixture = makeBotCleanupGitFixture(resources)
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: clientAutoFixture,
          worktreeMeta: {
            displayName: 'remote-auto',
            automationProvenance: {
              kind: 'created-by-automation',
              automationId: 'remote-auto-1',
              automationRunId: 'remote-run-1',
              automationNameSnapshot: 'Remote bot auto',
              automationRunTitleSnapshot: 'Remote bot auto',
              executionTargetType: 'local',
              executionTargetId: 'local',
              projectId: clientAutoFixture.repo.id,
              createdAt: BOT_CLEANUP_IDLE_AT,
              origin: 'client'
            }
          } as unknown as WorktreeMeta,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({
      action: 'keep',
      cause: 'unverified-cross-host-ownership',
      reason: 'bot-workspace'
    })

    // Corrupt/locked orchestration.db fails closed without throwing.
    const corruptDbFixture = makeBotCleanupGitFixture(resources)
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: corruptDbFixture,
          orchestrationDbThrows: true,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided.action
    ).toBe('keep')

    // Unreadable bot items store fails closed.
    const unreadableItemsFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-unreadable-items',
      worktreeId: unreadableItemsFixture.worktreeId
    })
    expect(
      (
        await evaluateBotCleanupHarness({
          fixture: unreadableItemsFixture,
          db,
          botItemsReadFails: true,
          summaryOverrides: { bot: 'Eng Bot' }
        })
      ).decided
    ).toEqual({ action: 'keep', cause: 'open-bot-item', reason: 'bot-workspace' })
  })
})
