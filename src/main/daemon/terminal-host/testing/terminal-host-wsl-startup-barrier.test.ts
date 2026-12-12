/** A wsl.exe pane's startup command waits for the guest's ready marker (#62268); native Windows shells do not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalHost } from '../terminal-host'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import {
  addWslShellReadyFeatureEnv,
  resolveWindowsBarrierShellPath
} from '../../shell-readiness/shell-ready'

vi.mock('../../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: vi.fn(async () => {})
}))

const MARKER = '\x1b]777;orca-shell-ready\x07'
const COMMAND = 'claude'

describe('Windows startup-command barrier', () => {
  let platformDescriptor: PropertyDescriptor | undefined
  let host: TerminalHost | null = null

  beforeEach(() => {
    platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  })

  afterEach(async () => {
    vi.useRealTimers()
    await host?.dispose()
    host = null
    if (platformDescriptor) {
      Object.defineProperty(process, 'platform', platformDescriptor)
    }
  })

  async function createPane(opts: {
    shellPath: string
    shellOverride?: string
    wslDistro?: string
    command?: string
  }) {
    const writes: string[] = []
    let emit: (data: string) => void = () => {}
    let exit: (code: number) => void = () => {}
    host = new TerminalHost({
      spawnSubprocess: () =>
        ({
          pid: 4100,
          shellPath: opts.shellPath,
          getForegroundProcess: () => null,
          write: (data: string) => {
            writes.push(data)
          },
          resize: vi.fn(),
          kill: vi.fn(() => exit(0)),
          terminateOwnedTree: () => 'unavailable',
          forceKill: vi.fn(() => exit(137)),
          signal: vi.fn(),
          onData: (cb: (data: string) => void) => {
            emit = cb
          },
          onExit: (cb: (code: number) => void) => {
            exit = cb
          },
          dispose: vi.fn()
        }) satisfies SubprocessHandle
    })
    // The client-side gate decides what it asks the daemon for, exactly as the adapter does.
    const shellReadySupported =
      resolveWindowsBarrierShellPath({
        wslDistro: opts.wslDistro,
        shellOverride: opts.shellOverride
      }) !== ''
    await host.createOrAttach({
      sessionId: 'pane-1',
      cols: 80,
      rows: 24,
      command: opts.command ?? COMMAND,
      shellOverride: opts.shellOverride,
      shellReadySupported,
      streamClient: { onData: vi.fn(), onExit: vi.fn() }
    })
    const commandWrites = () => writes.filter((data) => data.includes(COMMAND))
    const allWrites = () => writes.join('')
    return { emit: (data: string) => emit(data), commandWrites, allWrites }
  }

  it('holds a WSL pane startup command until the guest prints the ready marker', async () => {
    vi.useFakeTimers()
    const pane = await createPane({ shellPath: 'wsl.exe', wslDistro: 'Ubuntu' })
    // Distro login output before the shell reads its tty must not release the command.
    pane.emit('Welcome to Ubuntu\r\n')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pane.commandWrites()).toEqual([])

    pane.emit(`${MARKER}user@host:~$ `)
    await vi.advanceTimersByTimeAsync(100)
    expect(pane.commandWrites()).toEqual([`${COMMAND}\r`])
  })

  it('never bracket-pastes into a WSL guest, which may be sh or dash', async () => {
    const pane = await createPane({
      shellPath: 'wsl.exe',
      wslDistro: 'Ubuntu',
      command: `${COMMAND} --one\n${COMMAND} --two`
    })
    pane.emit(`${MARKER}$ `)
    await vi.waitFor(() => expect(pane.allWrites()).toContain(`${COMMAND} --two\r`))
    expect(pane.allWrites()).not.toContain('\x1b[200~')
  })

  it('releases a WSL pane whose guest never prints a marker at the bounded timeout', async () => {
    vi.useFakeTimers()
    const pane = await createPane({ shellPath: 'wsl.exe', shellOverride: 'wsl.exe' })
    await vi.advanceTimersByTimeAsync(14_000)
    expect(pane.commandWrites()).toEqual([])
    await vi.advanceTimersByTimeAsync(1_500)
    expect(pane.commandWrites()).toEqual([`${COMMAND}\r`])
  })

  it.each([
    ['pwsh.exe', 'pwsh.exe'],
    ['cmd.exe', 'cmd.exe'],
    ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files\\Git\\bin\\bash.exe']
  ])('writes a %s pane startup command at once, with no barrier', async (shellPath, override) => {
    const pane = await createPane({ shellPath, shellOverride: override })
    expect(pane.commandWrites()).toEqual([`${COMMAND}\r`])
  })

  it('does not hold a WSL pane when the daemon fell back to a native shell', async () => {
    const pane = await createPane({ shellPath: 'powershell.exe', wslDistro: 'Ubuntu' })
    expect(pane.commandWrites()).toEqual([`${COMMAND}\r`])
  })
})

describe('WSL guest readiness request', () => {
  it('asks the guest for the marker only when a startup command waits on it', () => {
    const withCommand: Record<string, string> = { WSLENV: 'ORCA_PANE_KEY/u' }
    addWslShellReadyFeatureEnv(withCommand, true)
    expect(withCommand.ORCA_SHELL_FEATURES).toBe('ready')
    expect(withCommand.WSLENV.split(':')).toContain('ORCA_SHELL_FEATURES/u')

    // An inherited selection must not reach a plain guest shell.
    const plain: Record<string, string> = { WSLENV: '', ORCA_SHELL_FEATURES: 'ready' }
    addWslShellReadyFeatureEnv(plain, false)
    expect(plain.ORCA_SHELL_FEATURES).toBeUndefined()
    expect(plain.WSLENV).not.toContain('ORCA_SHELL_FEATURES')
  })
})
