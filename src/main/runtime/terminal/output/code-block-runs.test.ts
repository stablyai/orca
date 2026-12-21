import { expect, it } from 'vitest'
import { CodeBlockRuns } from './code-block-runs'

const mark = `__orca_run_${'c'.repeat(32)}`

// The proof behind a run's Stop and its end: only the run's own PTY printing the whole mark counts.
it('proves a start and an exit only for the PTY that printed the marks, even split across chunks', () => {
  const runs = new CodeBlockRuns()
  runs.expect(mark)
  runs.bind(mark, { handle: 'term-run', ptyId: 'pty-run' })
  runs.scan('pty-other', `\x1b[8m${mark}_start\x1b[0m\n`)
  runs.scan('pty-run', `'${mark}' bash\r\n`)
  expect(runs.stateOn(mark, 'pty-run')).toEqual({ started: false })
  runs.scan('pty-run', `\x1b[8m${mark}_st`)
  runs.scan('pty-run', 'art\x1b[0m\r\n')
  expect(runs.stateOn(mark, 'pty-run')).toEqual({ started: true })
  expect(runs.stateOn(mark, 'pty-other')).toEqual({ started: false })
  expect(runs.stateOn(`__orca_run_${'d'.repeat(32)}`, 'pty-run')).toEqual({ started: false })
  runs.scan('pty-other', `\r\n${mark}_done_0\r\n`)
  runs.scan('pty-run', `out\r\n${mark}_done_1`)
  const guard = runs.writeGuard('pty-run')
  expect(() => guard?.('pty-run')).not.toThrow()
  runs.scan('pty-run', `27\r\n`)
  expect(runs.stateOn(mark, 'pty-run')).toEqual({ started: true, exitCode: 127 })
  expect(() => guard?.('pty-run')).toThrow('terminal_guard_not_writable')
  expect(runs.writeGuard('pty-other')).toBeUndefined()
  // The exit outlives the run's PTY, for the handle the run was made with.
  runs.forgetPty('pty-run')
  expect(runs.finishedOn(mark, 'term-run')).toEqual({ started: true, exitCode: 127 })
  expect(runs.finishedOn(mark, 'term-other')).toBeUndefined()
})
