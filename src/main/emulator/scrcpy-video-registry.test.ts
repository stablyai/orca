import { afterEach, expect, it } from 'vitest'
import { scrcpyVideoRegistry, type ScrcpyVideoFrameMessage } from './scrcpy-video-registry'

const frame = (pts: number, keyFrame: boolean, byteLength = 4): ScrcpyVideoFrameMessage => ({
  config: false,
  keyFrame,
  pts: String(pts),
  bytes: new ArrayBuffer(byteLength)
})

function replayTo(deviceId: string): string[] {
  const seen: string[] = []
  scrcpyVideoRegistry.subscribe(deviceId, (event) =>
    seen.push(event.type === 'frame' ? event.frame.pts : event.type)
  )
  return seen
}

afterEach(() => scrcpyVideoRegistry.stop('device'))

it('never replays a GOP with missing frames to a late viewer', () => {
  let closed = 0
  scrcpyVideoRegistry.register('device', () => closed++)
  scrcpyVideoRegistry.pushFrame('device', frame(0, true))
  scrcpyVideoRegistry.pushFrame('device', frame(1, true))
  // scrcpy's encoder sends a keyframe every 600 frames.
  for (let pts = 2; pts <= 600; pts++) {
    scrcpyVideoRegistry.pushFrame('device', frame(pts, false))
  }
  expect(replayTo('device')).toEqual(Array.from({ length: 600 }, (_, index) => String(index + 1)))

  // Too big to keep: the viewer is told to restart rather than given a partial GOP.
  scrcpyVideoRegistry.pushFrame('device', frame(601, false, 65 * 1024 * 1024))
  scrcpyVideoRegistry.pushFrame('device', frame(602, false))
  expect(closed).toBe(0)
  expect(replayTo('device')).toEqual(['end'])
  expect(closed).toBe(1)
})
