import { describe, expect, it, vi } from 'vitest'
import { installPtyClaudeOldTerminalIpcHandler } from './claude-old-terminal'
import { noopPtyIpcSurface, setPtyHostBindings } from '../pty-host-bindings'

const checkedDistros = vi.hoisted((): string[] => [])

vi.mock('../../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  isTerminalOnLegacyDaemon: () => true
}))
vi.mock('../../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  getClaudeProfileRouter: () => undefined,
  getClaudeWslProfileRouter: () => ({
    systemDefaultRunsAnotherAccount: async (distro: string) => {
      checkedDistros.push(distro)
      return false
    }
  })
}))

describe('pty:openedBeforeClaudeAccounts', () => {
  it("checks the running shell's WSL distro over the workspace's current one", async () => {
    let ask: ((args: unknown) => unknown) | undefined
    setPtyHostBindings({
      ipc: {
        ...noopPtyIpcSurface,
        handle: (_channel, listener) => {
          ask = (args) => listener(Object.create(null), args)
        }
      }
    })
    installPtyClaudeOldTerminalIpcHandler({
      getLocalPtyProviderStartupPromise: () => undefined,
      runtime: {
        ptyRecordOf: (ptyId) => (ptyId === 'running' ? { wslDistro: 'Ubuntu' } : undefined)
      }
    })
    const target = { runtime: 'wsl', wslDistro: 'Debian' }

    await ask?.({ id: 'running', target })
    await ask?.({ id: 'unknown', target })

    expect(checkedDistros).toEqual(['Ubuntu', 'Debian'])
    setPtyHostBindings({})
  })
})
