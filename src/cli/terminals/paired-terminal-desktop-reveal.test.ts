import { expect, it, vi } from 'vitest'
import { RuntimeClient } from '../runtime/client'
import type * as Environments from '../runtime/pairing/environments'
import { revealPairedTerminalOnLocalDesktop } from './paired-terminal-desktop-reveal'

vi.mock('../runtime/pairing/environments', async (load) => ({
  ...(await load<typeof Environments>()),
  resolveEnvironment: async () => ({ id: 'env-m4' })
}))

// A server terminal with no tab (`pty:<id>`) has nothing a window here can show, so even a
// window that answers yes must not make the CLI claim it navigated.
it.each([
  ['tab-1', true],
  ['pty:42', false],
  ['', false]
] as const)('a paired terminal on tab %j is reported shown: %s', async (tabId, shown) => {
  const call = vi
    .spyOn(RuntimeClient.prototype, 'call')
    .mockImplementation(async (method: string) => ({
      id: method,
      ok: true,
      result:
        method === 'terminal.show'
          ? { terminal: { handle: 'term_1', worktreeId: 'repo::/w', tabId, leafId: 'leaf-1' } }
          : { reveal: { navigated: true } },
      _meta: { runtimeId: 'host' }
    }))
  try {
    const client = new RuntimeClient(process.cwd(), undefined, null, 'M4 Air')
    expect(await revealPairedTerminalOnLocalDesktop(client, 'term_1')).toBe(shown)
  } finally {
    call.mockRestore()
  }
})
