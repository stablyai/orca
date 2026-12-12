import { expect, it } from 'vitest'
import { INSPECT_STARTED_MARKER } from './legacy-wsl-runtime-auth-drain-scripts'
import { inspectNeverStarted } from './legacy-wsl-runtime-auth-inspect-outcome'

it('an inspect timeout defers the launch only when the guest never printed its start marker', () => {
  // A slow WSL: wsl.exe ran out of its budget before the guest started (#53572).
  expect(inspectNeverStarted({ code: null, stdout: '', stderr: '', timedOut: true })).toBe(true)
  expect(
    inspectNeverStarted({
      code: null,
      stdout: '',
      stderr: 'wsl.exe: still connecting',
      timedOut: true
    })
  ).toBe(true)
  // The guest started its recovery and was cut off: the launch still stops (#46533).
  expect(
    inspectNeverStarted({
      code: null,
      stdout: `${INSPECT_STARTED_MARKER}\n`,
      stderr: '',
      timedOut: true
    })
  ).toBe(false)
  // wsl.exe's own exit -1 stays the deferral it was.
  expect(inspectNeverStarted({ code: -1, stdout: '', stderr: '', timedOut: false })).toBe(true)
  expect(inspectNeverStarted({ code: -1, stdout: '', stderr: 'boom', timedOut: false })).toBe(false)
})
