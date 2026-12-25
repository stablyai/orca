import { expect, it } from 'vitest'
import { settledStructuredSendAnswer } from '../../delivery/structured-agent-session-queued-send-answer'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'

it('proves a send was never taken only after sends still waiting their turn', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    await rig.workingSend()
    const earlierWork = Promise.withResolvers<void>()
    void rig.host.serialize(SESSION, () => earlierWork.promise)
    const waiting = rig.send('arrived behind earlier work')
    expect(await rig.host.sendAnswer(SESSION, waiting.id)).toEqual({ kind: 'absent' })

    const answer = settledStructuredSendAnswer(rig.host, SESSION, waiting.id)
    earlierWork.resolve()
    expect((await answer).kind).not.toBe('absent')
    const neverSent = `${waiting.id.slice(0, -1)}${waiting.id.endsWith('0') ? '1' : '0'}`
    expect(await settledStructuredSendAnswer(rig.host, SESSION, neverSent)).toEqual({
      kind: 'absent'
    })
    await waiting.result
  } finally {
    await rig.dispose()
  }
})
