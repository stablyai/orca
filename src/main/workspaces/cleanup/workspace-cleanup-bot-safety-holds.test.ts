import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { UNCACHED_LINKED_PR_STATE } from '../../../shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeMeta } from '../../../shared/worktree/meta-types'
import { BotItemsStore } from '../../bots/bot-items-store'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  BOT_CLEANUP_IDLE_AT,
  BOT_CLEANUP_NOW,
  BotCleanupTestResources,
  evaluateBotCleanupHarness,
  makeBotCleanupGitFixture,
  makeBotCleanupPRInfo,
  seedBotWorkerDispatch
} from './workspace-cleanup-bot-test-fixture'

const structuredHostMock = vi.hoisted(() => ({
  host: null as {
    deps?: {
      store?: {
        listWorkspaceSessions: (location: {
          executionHostId: string
          wslDistro: string | null
          workspaceId: string
          workspaceKind: string
        }) => { sessionIds: string[]; hasUnreadable: boolean }
      }
    }
    readStatusSummary?: (sessionId: string) =>
      | {
          usageLimitContinue?: { state: 'scheduled' | 'off'; resetsAt: number; continueAt?: number }
        }
      | undefined
  } | null
}))

vi.mock('../../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => structuredHostMock.host
}))

const resources = new BotCleanupTestResources()

afterEach(() => {
  structuredHostMock.host = null
  resources.disposeAll()
})

describe('Option 1 bot worktree auto-cleanup safety holds', () => {
  it('holds dedicated bot worktrees with uncommitted edits, ignored local files, dirty editor buffers, or unpushed commits', async () => {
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

    const envFixture = makeBotCleanupGitFixture(resources, { ignoredEnvFile: true })
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-env', worktreeId: envFixture.worktreeId })
    const envRes = await evaluateBotCleanupHarness({
      fixture: envFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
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

  it('holds dedicated bot worktrees with active, paused, or usage-limit-waiting workers', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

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

    const pausedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-paused',
      worktreeId: pausedFixture.worktreeId,
      workerState: 'stopped',
      dispatchStatus: 'completed',
      releaseState: 'retained',
      retainedReason: 'user_kept'
    })
    const pausedRes = await evaluateBotCleanupHarness({
      fixture: pausedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(pausedRes.decided).toEqual({ action: 'keep', cause: 'no-rule-matched' })

    const limitFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-limit',
      worktreeId: limitFixture.worktreeId,
      assigneeSessionId: 'sess-limit-1'
    })
    structuredHostMock.host = {
      deps: {
        store: {
          listWorkspaceSessions: () => ({ sessionIds: ['sess-limit-1'], hasUnreadable: false })
        }
      },
      readStatusSummary: (sessionId) =>
        sessionId === 'sess-limit-1'
          ? {
              usageLimitContinue: {
                state: 'scheduled',
                resetsAt: BOT_CLEANUP_NOW + 3_600_000,
                continueAt: BOT_CLEANUP_NOW + 3_600_000
              }
            }
          : undefined
    }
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

  it('holds dedicated bot worktrees with an open, draft, or uncached linked PR', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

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
        [`${openPrFixture.repo.id}::bot/open-pr`]: { data: openPR, fetchedAt: BOT_CLEANUP_NOW }
      }
    })
    expect(openRes.decided).toEqual({ action: 'keep', cause: 'open-pr', reason: 'bot-workspace' })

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
  })

  it('holds dedicated bot worktrees referenced by an open bot item, unanswered question, or queued report', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)
    const items = BotItemsStore.open(':memory:')
    resources.openItemStores.push(items)

    const itemFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-item', worktreeId: itemFixture.worktreeId })
    const botActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-1' }
    const otherChatActor = { kind: 'bot' as const, botId: 'bot-1', chatId: 'chat-2' }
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

    items.set(
      added.uid,
      { status: 'needs_you', comment: 'Should we ship this?' },
      botActor,
      BOT_CLEANUP_NOW
    )
    const needsYouRes = await evaluateBotCleanupHarness({
      fixture: itemFixture,
      db,
      itemStore: items,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(needsYouRes.decided).toEqual({
      action: 'keep',
      cause: 'unanswered-question',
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

    const qFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, { dispatchId: 'ctx-question', worktreeId: qFixture.worktreeId })
    db.db
      .prepare(
        `INSERT INTO question_threads (message_id, run_id, dispatch_id, asker_handle, status)
         VALUES ('msg-q-1', 'run-1', 'ctx-question', 'term-1', 'pending')`
      )
      .run()
    const pendingQRes = await evaluateBotCleanupHarness({
      fixture: qFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(pendingQRes.decided).toEqual({
      action: 'keep',
      cause: 'unanswered-question',
      reason: 'bot-workspace'
    })

    const reportFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-report',
      worktreeId: reportFixture.worktreeId
    })
    db.db
      .prepare(
        `INSERT INTO messages (id, run_id, from_handle, to_handle, subject, body, type, read)
         VALUES ('msg-done-1', 'run-1', 'dispatch:ctx-report', 'coord-1', 'Done', 'Summary', 'worker_done', 0)`
      )
      .run()
    const queuedReportRes = await evaluateBotCleanupHarness({
      fixture: reportFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(queuedReportRes.decided).toEqual({
      action: 'keep',
      cause: 'queued-report',
      reason: 'bot-workspace'
    })

    db.db.prepare("UPDATE messages SET read = 1 WHERE id = 'msg-done-1'").run()
    const readReportRes = await evaluateBotCleanupHarness({
      fixture: reportFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(readReportRes.decided).toEqual({ action: 'delete', reason: 'bot-workspace' })
  })

  it('holds shared/recurring folder workspaces and recurring automation targets', async () => {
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
    const recurringRes = await evaluateBotCleanupHarness({
      fixture: recurringFixture,
      db,
      automations: [recurringAuto],
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(recurringRes.decided).toEqual({
      action: 'keep',
      cause: 'recurring-automation-target',
      reason: 'bot-workspace'
    })

    const sharedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-shared',
      worktreeId: sharedFixture.worktreeId
    })
    const sharedRes = await evaluateBotCleanupHarness({
      fixture: sharedFixture,
      db,
      summaryOverrides: {
        bot: 'Eng Bot',
        workspaceLineage: { parentWorkspaceKey: 'folder:shared-project-folder' }
      }
    })
    expect(sharedRes.decided).toEqual({ action: 'keep', cause: 'rules-off' })

    const reusedFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-reused',
      worktreeId: reusedFixture.worktreeId,
      createdWorktree: false
    })
    const reusedRes = await evaluateBotCleanupHarness({
      fixture: reusedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(reusedRes.decided).toEqual({ action: 'keep', cause: 'rules-off' })
  })

  it('fails closed for unverified cross-host ownership and unreadable bot items store', async () => {
    const db = new OrchestrationDb(':memory:')
    resources.openDbs.push(db)

    const crossStoreFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-cross-store',
      worktreeId: crossStoreFixture.worktreeId
    })
    const crossStoreRes = await evaluateBotCleanupHarness({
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
    expect(crossStoreRes.decided).toEqual({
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
    const federatedRes = await evaluateBotCleanupHarness({
      fixture: federatedFixture,
      db,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(federatedRes.decided).toEqual({
      action: 'keep',
      cause: 'unverified-cross-host-ownership',
      reason: 'bot-workspace'
    })

    const clientAutoFixture = makeBotCleanupGitFixture(resources)
    const clientAutoRes = await evaluateBotCleanupHarness({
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
    expect(clientAutoRes.decided).toEqual({
      action: 'keep',
      cause: 'unverified-cross-host-ownership',
      reason: 'bot-workspace'
    })

    const unreadableItemsFixture = makeBotCleanupGitFixture(resources)
    seedBotWorkerDispatch(db, {
      dispatchId: 'ctx-unreadable-items',
      worktreeId: unreadableItemsFixture.worktreeId
    })
    const unreadableRes = await evaluateBotCleanupHarness({
      fixture: unreadableItemsFixture,
      db,
      botItemsReadFails: true,
      summaryOverrides: { bot: 'Eng Bot' }
    })
    expect(unreadableRes.decided).toEqual({
      action: 'keep',
      cause: 'open-bot-item',
      reason: 'bot-workspace'
    })
  })
})
