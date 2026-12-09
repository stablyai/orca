import { afterEach, expect, it, vi } from 'vitest'
import { TerminalHost } from '../terminal-host'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'

vi.mock('../../../pty/process-retirement/pty-descendant-termination', () => ({
  killWithDescendantSweep: vi.fn(async () => {})
}))

let host: TerminalHost | undefined

afterEach(async () => {
  await host?.dispose()
  host = undefined
})

it('types the fallback shell’s own startup line instead of the requested one', async () => {
  const write = vi.fn()
  let notifyExit: (code: number) => void = () => {}
  host = new TerminalHost({
    spawnSubprocess: () =>
      ({
        pid: 99996,
        shellPath: 'C:\\Windows\\System32\\cmd.exe',
        startupCommand: 'claude --dangerously-skip-permissions -- "fix it"',
        getForegroundProcess: () => null,
        write,
        resize: vi.fn(),
        kill: () => notifyExit(0),
        terminateOwnedTree: () => 'unavailable',
        forceKill: () => notifyExit(137),
        signal: vi.fn(),
        onData: vi.fn(),
        onExit: (cb: (code: number) => void) => {
          notifyExit = cb
        },
        dispose: vi.fn()
      }) satisfies SubprocessHandle
  })
  await host.createOrAttach({
    sessionId: 'pane-cmd',
    cols: 80,
    rows: 24,
    command: "claude '--dangerously-skip-permissions' '--' 'fix it'",
    streamClient: { onData: vi.fn(), onExit: vi.fn() }
  })

  const typed = write.mock.calls.map(([data]) => String(data)).join('')
  expect(typed).toContain('claude --dangerously-skip-permissions -- "fix it"')
  expect(typed).not.toContain("'--dangerously-skip-permissions'")
})
