import { expect, it } from 'vitest'
import { MjpegFrameAccumulator } from './mjpeg-frame-parser'

it('keeps split end-marker bytes inside a quantization table with the outer frame', () => {
  const frame = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 67, 0, 0xff, 0xd9]),
    Buffer.alloc(62, 1),
    Buffer.from([0xff, 0xd9])
  ])
  const stream = new MjpegFrameAccumulator()
  expect(stream.push(frame.subarray(0, 8))).toEqual([])
  expect(stream.push(frame.subarray(8, -1))).toEqual([])
  expect(stream.push(Buffer.concat([frame.subarray(-1), frame]))).toEqual([frame, frame])
})
