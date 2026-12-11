// A WSL bridge pane's exit counts as the guest shell's own only when its exit marker says so.
import '../emulation/xterm-env-polyfill'
import { describe, expect, it } from 'vitest'
import { Session } from './session'
import type { TerminalExitCause } from '../../../shared/terminal/pty/lifecycle/terminal-exit-cause'

const marker = (status: number | string): string => `\x1b]777;orca-shell-exit:${status}\x07`

/**
 * A WSL (or native) session whose subprocess prints `chunks`, then exits with `code`, then prints
 * `afterExit` (output that lands after the exit).
 */
function exitCause(
  chunks: readonly string[],
  code: number,
  wslDistro?: string,
  afterExit: readonly string[] = []
) {
  let emit: (data: string) => void = () => {}
  let fireExit: (code: number) => void = () => {}
  const session = new Session({
    sessionId: 'wsl-exit-marker',
    subprocess: {
      pid: 4242,
      shellPath: 'wsl.exe',
      write: () => {},
      resize: () => {},
      kill: () => {},
      forceKill: () => {},
      terminateOwnedTree: () => 'unavailable',
      signal: () => {},
      getForegroundProcess: () => null,
      dispose: () => {},
      onData: (cb) => {
        emit = cb
        return { dispose: () => {} }
      },
      onExit: (cb) => {
        fireExit = cb
        return { dispose: () => {} }
      }
    },
    cols: 80,
    rows: 24,
    shellReadySupported: false,
    ...(wslDistro ? { wslDistro } : {})
  })
  let cause: TerminalExitCause | undefined
  session.attachClient({ onData: () => {}, onExit: (_code, _id, exitCause) => (cause = exitCause) })
  try {
    chunks.forEach((chunk) => emit(chunk))
    fireExit(code)
    afterExit.forEach((chunk) => emit(chunk))
    return cause
  } finally {
    session.dispose()
  }
}

describe('a WSL bridge session exit', () => {
  it("is the shell's own when its marker reports the exit code", () => {
    expect(exitCause(['$ exit 1\r\n', marker(1)], 1, 'Ubuntu')).toMatchObject({
      kind: 'exited',
      exitCode: 1,
      wslShellReportedExit: true
    })
  })

  it.each([9, 20, 23, 24])('finds a marker split across chunks at %i', (split) => {
    const whole = marker(12)
    expect(
      exitCause(['output', `more ${whole.slice(0, split)}`, whole.slice(split)], 12, 'Ubuntu')
    ).toMatchObject({ wslShellReportedExit: true })
  })

  it.each([
    ['one chunk', [`${marker(3)}\x1b]777;orca-shell-exit:bad\x07`]],
    ['two chunks', [marker(3), '\x1b]777;orca-shell-exit:bad\x07']]
  ])('keeps a valid marker behind a malformed one in %s', (_layout, chunks) => {
    expect(exitCause(chunks, 3, 'Ubuntu')).toMatchObject({ wslShellReportedExit: true })
  })

  it('finds a valid marker behind a run of unterminated prefixes', () => {
    // Within the 1 KB a marker stays in force for.
    const prefixes = '\x1b]777;orca-shell-exit:'.repeat(40)
    expect(exitCause([`${marker(3)}${prefixes}x\x07`], 3, 'Ubuntu')).toMatchObject({
      wslShellReportedExit: true
    })
    expect(
      exitCause([`${marker(3)}x\x1b]777;orca-shell-exit:1234\x07`], 3, 'Ubuntu')
    ).toMatchObject({ wslShellReportedExit: true })
  })

  it('takes a split status as a whole, never just its last digits', () => {
    const whole = marker(12)
    const split = whole.indexOf('12') + 1
    expect(exitCause([whole.slice(0, split), whole.slice(split)], 2, 'Ubuntu')).not.toHaveProperty(
      'wslShellReportedExit'
    )
  })

  // Exit first, marker after: nothing reported it before the exit, so the full stop path applies.
  it("is not the shell's own when its marker lands only after the exit", () => {
    expect(exitCause(['$ exit 1\r\n'], 1, 'Ubuntu', [marker(1)])).not.toHaveProperty(
      'wslShellReportedExit'
    )
  })

  it.each([
    ['no marker (a terminate kills the shell first)', ['$ sleep 100\r\n'], 1],
    ['a marker whose status differs from the exit code', [marker(0)], 1],
    ['a signal status (128 and up)', [marker(129)], 129],
    ['a marker followed by much more output', [marker(1), 'x'.repeat(2_000)], 1]
  ])("is not the shell's own with %s", (_label, chunks, code) => {
    expect(exitCause(chunks, code, 'Ubuntu')).not.toHaveProperty('wslShellReportedExit')
  })

  it('ignores the marker outside WSL', () => {
    expect(exitCause([marker(1)], 1)).not.toHaveProperty('wslShellReportedExit')
  })
})
