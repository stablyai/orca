import { expect, it } from 'vitest'
import { MjpegFrameAccumulator, SimulatorFrameAccumulator } from './mjpeg-frame-parser'

it('keeps a split quantization table intact when the final byte exceeds the pending cap', () => {
  const frame = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0, 67, 0, 0xff, 0xd9]),
    Buffer.alloc(62, 1),
    Buffer.from([0xff, 0xd9])
  ])
  const stream = new MjpegFrameAccumulator(frame.length - 1)
  expect(stream.push(frame.subarray(0, 8))).toEqual([])
  expect(stream.push(frame.subarray(8, -1))).toEqual([])
  expect(stream.push(Buffer.concat([frame.subarray(-1), frame]))).toEqual([frame, frame])
})

it('discards an oversized frame without promoting a nested image to a new frame', () => {
  const stream = new MjpegFrameAccumulator(12)
  const embedded = Buffer.from([0xff, 0xd8, 1, 2, 0xff, 0xd9])
  const next = Buffer.from([0xff, 0xd8, 3, 4, 0xff, 0xd9])
  const outer = Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 16]),
    Buffer.alloc(8),
    embedded
  ])
  expect(stream.push(outer.subarray(0, 13))).toEqual([])
  const tail = Buffer.concat([outer.subarray(13), Buffer.from([0xff, 0xd9]), next])
  expect(stream.push(tail)).toEqual([next])
})

it('keeps simulator parts isolated after an oversized part and a split header', () => {
  const stream = new SimulatorFrameAccumulator()
  const header = (size: number) =>
    Buffer.from(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${size}\r\n\r\n`)
  const next = Buffer.from([0xff, 0xd8, 3, 4, 0xff, 0xd9])
  const oversized = Buffer.alloc(2 * 1024 * 1024 + 1)
  expect(stream.push(header(oversized.length))).toEqual([])
  expect(stream.push(oversized)).toEqual([])
  const separator = Buffer.concat([Buffer.from('\r\n'), header(next.length)])
  const damaged = Buffer.from([0xff, 0xd8, 0xff, 0xfe, 0, separator.length + 6, 0xff, 0xd9])
  expect(
    stream.push(Buffer.concat([header(damaged.length), damaged, separator.subarray(0, 4)]))
  ).toEqual([])
  expect(stream.push(Buffer.concat([separator.subarray(4), next]))).toEqual([next])
})
