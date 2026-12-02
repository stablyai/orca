import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../../../../../../shared/agent-session/view/chat-pane-address'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  HOST_TEST_NOW,
  HOST_TEST_THREAD,
  hostTestAttachParams,
  hostTestOperationId,
  hostTestMessage
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { structuredMailboxCustody } from '../../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { getWorkerTerminalAutoReleaseScheduler } from '../../../../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createWorkerReleaseFixture, deferred } from './worker-release.test-fixture'
import { appendUsageLimitedTurn } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-usage-limited-turn.test-fixture'
import { agentHookServer } from '../../../../../../agent-hooks/server/agent-hook-server'
import { AGENT_CONVERSATION_METHODS } from '../../../agent-conversations/agent-conversation-methods'
import { RpcDispatcher } from '../../../../dispatcher'
import { deleteRetiredRun } from '../../../../../orchestration/db/maintenance/settled-run-retirement'
import { structuredWorkerReleasedAfter } from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-custody'
import { toSqliteUtcTimestamp } from '../../../../../orchestration/db/utc-timestamp'

const RESET = HOST_TEST_NOW + 60_000

it.each(['manual', 'automatic', 'usage limit', 'shared', 'concurrent chat'] as const)(
  'releases only the worker and keeps its tab only when alone (%s)',
  async (release) => {
    const sessionId = createOrcaSessionId(randomUUID)
    const { runtime, db, activeRunId, call } = createWorkerReleaseFixture()
    let now = HOST_TEST_NOW
    const rig = await createQueuedMessageTestRig({
      sessionId,
      restartable: true,
      now: () => now,
      hostDeps: {
        statusSink: {
          publish: (summary, subject) => agentHookServer.ingestStructuredStatus(summary, subject),
          forget: (subject) => agentHookServer.dropStructuredStatus(subject)
        }
      },
      ...(release === 'usage limit'
        ? {
            usageLimitAutoContinue: {
              isEnabled: () => true,
              isWorkspaceAsleep: () => false,
              subscribe: () => () => {},
              releasedAfterCut: (id, endedAt) => structuredWorkerReleasedAfter(db, id, endedAt)
            }
          }
        : {})
    })
    const scheduler = getWorkerTerminalAutoReleaseScheduler(runtime)
    setStructuredAgentSessionHost(rig.host)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    vi.spyOn(runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
    const unblockClose = deferred<void>()
    try {
      const { host } = rig
      await host.setSessionTabVisibility(sessionId, true)
      const tabId = host.getSessionTabId(sessionId)
      expect(tabId).toBeTruthy()
      const message = await rig.workingSend()
      await rig.settleAccepted(message, 'before-release')
      rig.providerEvents().appendItem(
        {
          provider: 'codex',
          threadId: HOST_TEST_THREAD,
          turnId: 'turn-before-release',
          ordinal: 1
        },
        {
          kind: 'turn',
          turnId: 'turn-before-release',
          userItemId: agentJournalSubmissionKey(message),
          state: 'completed',
          outcome: 'success',
          startedAt: HOST_TEST_NOW,
          completedAt: HOST_TEST_NOW
        },
        { turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      )
      await host.flushStreamedEvents(sessionId, true)
      await eventually(async () => {
        expect((await host.currentWork(sessionId))?.working()).toBe(false)
        expect(host.readStatusSummary(sessionId)?.status).toBe('idle')
      })
      if (release === 'usage limit') {
        const { journal } = await host.conversation(sessionId)
        await appendUsageLimitedTurn(journal, {
          fence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
          resetsAt: RESET,
          at: HOST_TEST_NOW + 1
        })
        expect(await host.readUsageLimitContinue(sessionId)).toMatchObject({ state: 'scheduled' })
      }
      const location = host.deps.store.getConversation(sessionId)!.location
      const { workspaceId: worktreeId } = location
      const otherSessionId = createOrcaSessionId(randomUUID)
      const openOtherChat = async () => {
        expect(
          await host.attach(
            QUEUED_RIG_CALLER,
            hostTestAttachParams(null, {
              location,
              envelope: {
                sessionId: otherSessionId,
                clientOperationId: hostTestOperationId(),
                expectedRuntimeFence: null,
                payloadFingerprint: ''
              },
              providerHandle: { kind: 'codex', threadId: randomUUID() }
            })
          )
        ).toMatchObject({ ok: true })
        await host.setSessionTabVisibility(otherSessionId, true)
        const body = hostTestMessage('keep working')
        await expect(
          host.send(QUEUED_RIG_CALLER, {
            envelope: rig.envelope(
              { body },
              'agentSession.send',
              hostTestOperationId(),
              otherSessionId
            ),
            body,
            userSend: true
          })
        ).resolves.toMatchObject({ ok: true })
        await eventually(() => expect(host.reads.agentRunning(otherSessionId)).toBe(true))
      }
      if (release === 'shared') {
        await openOtherChat()
      } else if (release === 'concurrent chat') {
        void host.serialize(sessionId, () => unblockClose.promise)
      }
      const task = db.createTask({ runId: activeRunId, spec: 'Keep the worker chat' })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: createOrcaSessionId(randomUUID) },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task.id,
        startOptions: {}
      })
      const handle = mintStructuredWorkerHandle()
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle,
        paneKey: mintStructuredWorkerPaneKey(sessionId),
        processIncarnation: structuredWorkerProcessIncarnation(sessionId),
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        worktreeId,
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'created'
      })
      const settledAt = HOST_TEST_NOW
      const clock = vi.spyOn(Date, 'now')
      try {
        clock.mockReturnValue(settledAt)
        expect(
          db.settleWorkerReport({
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'succeeded',
            result: 'done'
          }).action
        ).toBe('settled')
        if (release === 'automatic') {
          clock.mockReturnValue(settledAt + 119_999)
          await scheduler.releaseDue()
          const resource = db.getWorkerTerminalResourceByOwner(dispatch.id)
          expect(resource?.release_state).toBe('not_requested')
          clock.mockReturnValue(settledAt + 120_000)
          await scheduler.releaseDue()
        } else {
          const completed = call('orchestration.workerRelease', { dispatch: dispatch.id })
          if (release === 'concurrent chat') {
            await eventually(() => {
              expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe(
                'releasing'
              )
            })
            await openOtherChat()
            unblockClose.resolve()
          }
          expect(await completed).toMatchObject({
            state: 'released'
          })
        }
      } finally {
        clock.mockRestore()
      }

      expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe('released')
      expect(host.reads.agentRunning(sessionId)).toBe(false)
      if (release === 'shared' || release === 'concurrent chat') {
        expect(host.getSessionTabId(sessionId)).toBeNull()
        expect(host.getSessionTabId(otherSessionId)).toBeTruthy()
        expect(host.reads.agentRunning(otherSessionId)).toBe(true)
        return
      }
      expect(host.getSessionTabId(sessionId)).toBe(tabId)
      expect(structuredMailboxCustody(handle, db)).toBe('elsewhere')
      expect(structuredMailboxCustody(`dispatch:${dispatch.id}`, db)).toBe('elsewhere')

      const rpc = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
      expect(
        await rpc.dispatch({
          id: 'show',
          authToken: 'test-token',
          method: 'agent.show',
          params: { id: sessionId }
        })
      ).toMatchObject({
        ok: true,
        result: { places: [{ worktreeId, paneKey: chatPaneKey(sessionId) }] }
      })

      if (release === 'usage limit') {
        expect(host.deps.store.getRecord(sessionId)?.usageLimitContinueCancel).toBeUndefined()
        // SQLite uses its own clock for release receipts. Place that receipt on the rig's clock.
        db.db
          .prepare(
            'UPDATE worker_terminal_resources SET release_completed_at = ? WHERE owner_dispatch_id = ?'
          )
          .run(toSqliteUtcTimestamp(HOST_TEST_NOW + 1000), dispatch.id)
        now = RESET + 20_000
        await host.usageLimitContinue.tick()
        expect(host.reads.agentRunning(sessionId)).toBe(false)
        expect(host.deps.store.getRecord(sessionId)?.usageLimitContinueCancel).toMatchObject({
          resetsAt: RESET
        })
      }

      db.db.exec(`
        UPDATE runs SET created_at = '2000-01-01', updated_at = '2000-01-01';
        UPDATE tasks SET created_at = '2000-01-01', completed_at = '2000-01-01';
        UPDATE dispatch_contexts SET created_at = '2000-01-01', dispatched_at = '2000-01-01',
          completed_at = '2000-01-01', last_heartbeat_at = '2000-01-01';
        UPDATE worker_dispatches SET updated_at = '2000-01-01';
        UPDATE worker_terminal_resources SET updated_at = '2000-01-01';
        UPDATE messages SET created_at = '2000-01-01';
      `)
      expect(
        deleteRetiredRun(db, activeRunId, {
          isLiveHandle: (target) => structuredMailboxCustody(target, db) !== 'elsewhere',
          isLivePane: () => false,
          waitedMailboxes: () => []
        })
      ).toBe(true)
      expect(structuredMailboxCustody(handle, db)).toBe('elsewhere')
      const history = await host.history({ sessionId, direction: 'tail' })
      expect(history).toMatchObject({
        ok: true,
        page: {
          items: expect.arrayContaining([
            expect.objectContaining({
              body: expect.objectContaining({ blocks: [{ type: 'text', text: 'work on this' }] })
            })
          ])
        }
      })
      expect(host.reads.agentRunning(sessionId)).toBe(false)

      const fence = host.deps.store.getConversation(sessionId)!.currentFence
      const followUp = rig.send('after release', undefined, { fence })
      await expect(followUp.result).resolves.toMatchObject({ ok: true })
      await eventually(async () => {
        expect((await rig.submission(followUp.id))?.handedOverAt).toBeDefined()
      })
      expect(host.deps.store.getRecord(sessionId)?.providerHandleChain.at(-1)).toMatchObject({
        origin: 'resumed'
      })
      expect(host.getSessionTabId(sessionId)).toBe(tabId)
    } finally {
      unblockClose.resolve()
      scheduler.clear()
      setStructuredAgentSessionHost(null)
      db.close()
      await rig.dispose()
    }
  }
)
