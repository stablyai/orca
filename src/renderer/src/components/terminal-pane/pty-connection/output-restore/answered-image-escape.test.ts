import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { writeTerminalOutput } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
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

it('keeps the clipboard write in output that never got to the terminal before an answer painted', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  writeTerminalOutput(session.pane.terminal, `one${CLIPBOARD}\x1b[3`, { foreground: false })
  session.markHiddenOutputRestoreNeeded()
  answer(0, { seq: 20, pendingEscapeTailAnsi: '\x1b[3' })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`\x18\x1b^\x1b\\${CLIPBOARD}\x1b[3`)
})

it('makes the clipboard write that an answer ends in after the paint and the ones before it', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  const [replayed, written]: string[][] = [[], []]
  session.writeReplayData = (data) => void replayed.push(data)
  session.writePtyOutputToXterm = (data) => void written.push(data)
  const first = '\x1b]52;c;b25l\x07'
  const output = `${first}${CLIPBOARD.slice(0, -1)}`
  session.markHiddenOutputRestoreNeeded()
  session.dataCallback(first, { seq: first.length, rawLength: first.length })
  answer(0, { seq: output.length, pendingEscapeTailAnsi: CLIPBOARD.slice(0, -1) })
  await vi.advanceTimersByTimeAsync(100)
  const rest = '\x1b\\two'
  session.dataCallback(rest, { seq: output.length + 4, rawLength: 4 })
  // The terminal ignores clipboard writes while an image is painted.
  expect(replayed.join('')).not.toContain(']52;')
  expect(written).toEqual([`\x18\x1b^\x1b\\${first}`, `\x18\x1b^\x1b\\${CLIPBOARD}${rest}`])
})

it('makes a clipboard write that began in an earlier block when an answer cuts its end in half', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  const [first, second] = [CLIPBOARD.slice(0, 6), `${CLIPBOARD.slice(6)}two`]
  const end = first.length + second.length
  session.markHiddenOutputRestoreNeeded()
  session.dataCallback(first, { seq: first.length, rawLength: first.length })
  session.dataCallback(second, { seq: end, rawLength: second.length })
  answer(0, { seq: CLIPBOARD.length - 1, pendingEscapeTailAnsi: '\x1b' })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(`${CLIPBOARD}\x1b\\two`)
})

it('writes a block whose first character an answer cuts in half', async () => {
  const { getMainBufferSnapshot, answer } = createSnapshotRequests()
  const { session } = createRemotePane(getMainBufferSnapshot)
  let written = ''
  session.writePtyOutputToXterm = (data) => {
    written += data
  }
  session.markHiddenOutputRestoreNeeded()
  answer(0, { seq: 4 })
  await vi.advanceTimersByTimeAsync(100)
  const output = `😀${CLIPBOARD}`
  session.dataCallback(output, { seq: 3 + output.length, rawLength: output.length })
  await vi.advanceTimersByTimeAsync(100)
  expect(written).toBe(output)
  expect(getMainBufferSnapshot).toHaveBeenCalledTimes(1)
})
