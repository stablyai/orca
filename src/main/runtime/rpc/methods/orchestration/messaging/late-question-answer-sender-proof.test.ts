import { expect, it, vi } from 'vitest'
import { createWorkerReleaseFixture } from '../worker/release/worker-release.test-fixture'

it.each([true, false])(
  'tells the worker’s host who sent both replies only when proven: %s',
  async (proven) => {
    const { db, runtime, activeRunId, call } = createWorkerReleaseFixture()
    try {
      vi.spyOn(
        runtime.parts.orchestration,
        'verifyOrchestrationCompatibilityCaller'
      ).mockReturnValue(
        proven
          ? {
              hostScope: { kind: 'local', hostId: 'local' },
              terminalHandle: 'term_coord',
              paneKey: 'pane',
              processIncarnation: 'incarnation',
              launchTokenHash: 'hash'
            }
          : null
      )
      vi.spyOn(
        runtime.parts.orchestration,
        'ensureOrchestrationFederationRelay'
      ).mockImplementation(() => {})
      const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
        creator: { kind: 'system' },
        maxDepth: 3,
        taskRunId: activeRunId,
        taskSpec: 'Plan a deployment',
        startOptions: {},
        federation: {
          environmentId: 'env',
          environmentName: 'Lab',
          peerFingerprint: 'peer',
          protocolVersion: 2
        }
      })
      db.workerDispatches.markWorkerDispatchReady(dispatch.id)
      const { message } = db.questions.createQuestion({
        runId: activeRunId,
        dispatchId: dispatch.id,
        askerHandle: `dispatch:${dispatch.id}`,
        question: 'Which bucket?'
      })
      const reply = (body: string) =>
        call('orchestration.reply', { from: 'term_coord', id: message.id, body })
      await reply('Please wait.')
      await reply('Use the second bucket.')
      // The first goes as the question's reply and the later one as mail.
      const queue = db.relayAcks.listPendingFederationRelay(dispatch.id, 'to_worker')
      expect(queue.map((item) => item.kind)).toEqual(['reply', 'control_message'])
      expect(queue.map((item) => JSON.parse(item.payload).senderKnown)).toEqual(
        proven ? [true, true] : [undefined, undefined]
      )
    } finally {
      db.close()
    }
  }
)
