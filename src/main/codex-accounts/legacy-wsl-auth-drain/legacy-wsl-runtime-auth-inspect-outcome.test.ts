import { expect, it } from 'vitest'
import { INSPECT_STARTED_MARKER } from './legacy-wsl-runtime-auth-drain-scripts'
import { inspectNeverStarted } from './legacy-wsl-runtime-auth-inspect-outcome'

it('an inspect timeout never counts as a guest that did not start', () => {
  // Codex could then start on an older login than the old home holds (#53572).
  expect(inspectNeverStarted({ code: null, stdout: '', stderr: '', timedOut: true })).toBe(false)
  expect(
    inspectNeverStarted({
      code: null,
      stdout: `${INSPECT_STARTED_MARKER}\n`,
      stderr: '',
      timedOut: true
    })
  ).toBe(false)
  expect(inspectNeverStarted({ code: -1, stdout: '', stderr: '', timedOut: false })).toBe(true)
  expect(inspectNeverStarted({ code: -1, stdout: '', stderr: 'boom', timedOut: false })).toBe(false)
})
