import { expect, it } from 'vitest'
import { CodeBlockRunStarts } from './code-block-run-starts'

const mark = `__orca_run_${'c'.repeat(32)}`

// The proof behind a run's Stop: only the run's own PTY printing the whole start mark counts.
it('proves a start only for the PTY that printed the mark, even split across chunks', () => {
  const starts = new CodeBlockRunStarts()
  starts.expect(mark)
  starts.bind(mark, 'pty-run')
  starts.scan('pty-other', `\x1b[8m${mark}_start\x1b[0m\n`)
  starts.scan('pty-run', `'${mark}' bash\r\n`)
  expect(starts.startedOn(mark, 'pty-run')).toBe(false)
  starts.scan('pty-run', `\x1b[8m${mark}_st`)
  starts.scan('pty-run', 'art\x1b[0m\n')
  expect(starts.startedOn(mark, 'pty-run')).toBe(true)
  expect(starts.startedOn(mark, 'pty-other')).toBe(false)
  expect(starts.startedOn(`__orca_run_${'d'.repeat(32)}`, 'pty-run')).toBe(false)
  starts.forgetPty('pty-run')
  expect(starts.startedOn(mark, 'pty-run')).toBe(false)
})
