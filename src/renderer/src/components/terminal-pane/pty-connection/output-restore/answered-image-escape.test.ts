import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { createRemotePane, createSnapshotRequests } from './hidden-output-restore-pane-fixture'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const CLIPBOARD = '\x1b]52;c;aGk=\x1b\\'

// One block holds the start and the rest of the escape that the image ends in.
it.each([
  ['a color', '\x1b[31mtwo', '\x1b[3', '1mtwo'],
  [
    'the end of a clipboard write',
    `${CLIPBOARD}two`,
    CLIPBOARD.slice(0, -1),
    `${CLIPBOARD}\x1b\\two`
  ]
])('goes on inside %s that an answer cuts in half', async (_what, output, shown, expected) => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  session.markHiddenOutputRestoreNeeded()
  answer(0, {
    seq: shown.length,
    pendingEscapeTailAnsi: shown.slice(shown.lastIndexOf('\x1b'))
  })
  await vi.advanceTimersByTimeAsync(100)
  const callbacks = { onData: session.dataCallback }
  const meta = { seq: output.length, rawLength: output.length }
  createPtyOutputProcessor({}).processData(output, callbacks, {}, meta)
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(expected)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
})
