import { expect, it } from 'vitest'
import { encodeTerminalStreamJson } from '../../../../../shared/terminal/stream/terminal-stream-protocol'
import { decodeSnapshotInfo } from './remote-terminal-snapshot-decode'

const decodedSubscription = (header: Record<string, unknown>): boolean | undefined =>
  decodeSnapshotInfo(encodeTerminalStreamJson(header))?.mode2031Subscribed

it('reads the owner’s mode-2031 state only from a sequenced image', () => {
  // A withdrawal must survive decoding as `false`, or a recovered viewer keeps pushing ?997.
  expect(decodedSubscription({ seq: 7, mode2031Subscribed: false })).toBe(false)
  expect(decodedSubscription({ seq: 7, mode2031Subscribed: true })).toBe(true)
  // Unsequenced images prove nothing, and older hosts omit the field: both stay unknown.
  expect(decodedSubscription({ mode2031Subscribed: true })).toBeUndefined()
  expect(decodedSubscription({ seq: 7 })).toBeUndefined()
})
