import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { getWorkerTerminalAutoReleaseScheduler } from '../../../../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { createWorkerReleaseFixture } from './worker-release.test-fixture'

it.each(['manual', 'automatic'] as const)(
  'keeps the chat and resumes the same conversation after %s release',
  async (release) => {
    const sessionId = createOrcaSessionId(randomUUID)
    const rig = await createQueuedMessageTestRig({ sessionId, restartable: true })
    const { runtime, db, activeRunId, call } = createWorkerReleaseFixture()
    const scheduler = getWorkerTerminalAutoReleaseScheduler(runtime)
    setStructuredAgentSessionHost(rig.host)
    vi.spyOn(runtime, 'ensureStructuredAgentSessionHost').mockResolvedValue(undefined)
    try {
      const { host } = rig
      await host.setSessionTabVisibility(sessionId, true)
      const tabId = host.getSessionTabId(sessionId)
      expect(tabId).toBeTruthy()
      const message = await rig.workingSend()
      await rig.settleAccepted(message, 'before-release')
      const worktreeId = host.deps.store.getConversation(sessionId)!.location.workspaceId
      const task = db.createTask({ runId: activeRunId, spec: 'Keep the worker chat' })
      const { dispatch } = db.createStartingWorkerDispatch({
        creator: { kind: 'session', orcaSessionId: createOrcaSessionId(randomUUID) },
        maxDepth: Number.MAX_SAFE_INTEGER,
        taskId: task.id,
        startOptions: {}
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: mintStructuredWorkerHandle(),
        paneKey: mintStructuredWorkerPaneKey(sessionId),
        processIncarnation: structuredWorkerProcessIncarnation(sessionId),
        hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
        worktreeId,
        setupState: 'not_applicable',
        effects: [],
        terminalOwnership: 'created'
      })
      const settledAt = Date.parse('2027-01-15T08:00:00Z')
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
          expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe(
            'not_requested'
          )
          clock.mockReturnValue(settledAt + 120_000)
          await scheduler.releaseDue()
        } else {
          await expect(call('orchestration.workerRelease', { dispatch: dispatch.id })).resolves
            .toMatchObject({ state: 'released' })
        }
      } finally {
        clock.mockRestore()
      }

      expect(db.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe('released')
      expect(host.reads.agentRunning(sessionId)).toBe(false)
      expect(host.getSessionTabId(sessionId)).toBe(tabId)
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
      scheduler.clear()
      setStructuredAgentSessionHost(null)
      db.close()
      await rig.dispose()
    }
  }
)
