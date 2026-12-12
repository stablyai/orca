import '../emulation/xterm-env-polyfill'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Session } from './session'
import type { SubprocessHandle } from './session-subprocess-handle'

const originalPlatform = process.platform
const COMMAND_STARTED = '\x1b]133;C\x07'
const IDLE_PROMPT = `${COMMAND_STARTED}\x1b]133;D;0\x07\x1b]133;A\x07$ `

afterEach(() => {
  vi.useRealTimers()
  Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
})

async function sessionShowing(foregroundProcess: string, output: string) {
  let emit: (data: string) => void = () => {}
  const subprocess = {
    pid: 4242,
    getForegroundProcess: () => foregroundProcess,
    write: vi.fn(),
    resize: vi.fn(),
    clear: vi.fn(),
    kill: vi.fn(),
    forceKill: vi.fn(),
    terminateOwnedTree: () => 'unavailable',
    signal: vi.fn(),
    onData: (cb) => {
      emit = cb
      return { dispose: () => {} }
    },
    onExit: () => ({ dispose: () => {} }),
    dispose: vi.fn()
  } satisfies SubprocessHandle
  const session = new Session({
    sessionId: 'clear-session',
    cols: 80,
    rows: 24,
    subprocess,
    shellReadySupported: false
  })
  emit(output)
  await session.settleShellOwnershipConfirmation()
  return { session, subprocess }
}

describe('Session.clearScrollback', () => {
  it('leaves an idle shell prompt alone', async () => {
    const { session, subprocess } = await sessionShowing('zsh', IDLE_PROMPT)

    session.clearScrollback()

    expect(subprocess.resize).not.toHaveBeenCalled()
    expect(subprocess.write).not.toHaveBeenCalled()
  })

  it('makes a foreground main-screen TUI redraw by resizing its PTY one row and back', async () => {
    const { session, subprocess } = await sessionShowing('pi', `${COMMAND_STARTED}> composer`)
    vi.useFakeTimers()

    session.clearScrollback()

    expect(subprocess.resize.mock.calls).toEqual([[80, 23]])
    vi.advanceTimersByTime(250)
    expect(subprocess.resize.mock.calls).toEqual([
      [80, 23],
      [80, 24]
    ])
    // Typing into an agent's composer to force a redraw would corrupt its input.
    expect(subprocess.write).not.toHaveBeenCalled()
  })

  it('leaves an empty PowerShell prompt to its Ctrl+L redraw', async () => {
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    const { session, subprocess } = await sessionShowing('pwsh.exe', 'PS C:\\> ')

    session.clearScrollback()

    expect(subprocess.write.mock.calls).toEqual([['\x0c']])
    expect(subprocess.resize).not.toHaveBeenCalled()
  })
})
