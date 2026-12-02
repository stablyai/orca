import { describe, expect, it } from 'vitest'
import { parseWorkerLifecycleNativeEvent } from './worker-lifecycle-native-protocol'

describe('native worker lifecycle event admission', () => {
  it('decodes the ready boundary and both request variants without widening their fields', () => {
    const frames = [
      { type: 'ready', protocol: 2, pid: 123, version: 42 },
      {
        type: 'request',
        id: 'r1',
        operation: 'worker_done',
        requestId: 'done1',
        outcome: 'succeeded',
        body: 'Finished the assigned task.'
      },
      { type: 'request', id: 'r2', operation: 'receipt', requestId: 'done1' }
    ]
    for (const frame of frames) {
      expect(parseWorkerLifecycleNativeEvent(JSON.parse(JSON.stringify(frame)))).toEqual(frame)
      expect(parseWorkerLifecycleNativeEvent({ ...frame, token: 'owner' })).toBeUndefined()
    }
  })

  it('refuses a command or foreign binding instead of treating it as a lifecycle report', () => {
    const receipt = { type: 'request', id: 'r1', operation: 'receipt', requestId: 'done1' }
    expect(
      parseWorkerLifecycleNativeEvent({ ...receipt, operation: 'exec', command: 'true' })
    ).toBeUndefined()
    expect(
      parseWorkerLifecycleNativeEvent({ ...receipt, dispatchId: 'another-dispatch' })
    ).toBeUndefined()
    expect(
      parseWorkerLifecycleNativeEvent({ type: 'authenticated', codexPid: -1, codexVersion: 1 })
    ).toBeUndefined()
  })
})
