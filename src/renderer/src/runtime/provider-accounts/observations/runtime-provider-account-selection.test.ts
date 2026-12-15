import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  selectClaudeProviderAccount,
  selectCodexProviderAccount
} from './runtime-provider-account-selection'
import { SelectCodexAccountForTargetParams } from '../../../../../shared/rpc-contract/accounts/accounts-params'

const mocks = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))

const remote = { kind: 'environment' as const, environmentId: 'paired' }

describe('remote provider account selection', () => {
  beforeEach(() => {
    mocks.rpc.mockReset()
    mocks.rpc.mockResolvedValue({ accounts: [], activeAccountId: null })
  })

  it('keeps the WSL target when Codex goes back to the system default', async () => {
    await selectCodexProviderAccount(remote, {
      accountId: null,
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    expect(mocks.rpc).toHaveBeenCalledWith(
      remote,
      'accounts.selectCodexForTarget',
      { accountId: null, target: { runtime: 'wsl', wslDistro: 'Ubuntu' } },
      expect.any(Object)
    )
  })

  it('sends an unnamed WSL distro as the all-distros target', async () => {
    await selectCodexProviderAccount(remote, { accountId: null, runtime: 'wsl', wslDistro: ' ' })

    expect(mocks.rpc).toHaveBeenCalledWith(
      remote,
      'accounts.selectCodexForTarget',
      { accountId: null, target: { runtime: 'wsl', wslDistro: null } },
      expect.any(Object)
    )
  })

  it('keeps concrete WSL account IDs on the plain Codex method for older hosts', async () => {
    await selectCodexProviderAccount(remote, {
      accountId: 'wsl-account',
      runtime: 'wsl',
      wslDistro: 'Ubuntu'
    })

    expect(mocks.rpc).toHaveBeenCalledWith(
      remote,
      'accounts.selectCodex',
      { accountId: 'wsl-account', manualSwitchMode: 'interactive' },
      expect.any(Object)
    )
  })

  it('sends a local host Codex select that the host accepts', async () => {
    await selectCodexProviderAccount({ kind: 'local' }, { accountId: null, runtime: 'host' })

    const [, method, params] = mocks.rpc.mock.calls[0]
    expect(method).toBe('accounts.selectCodexForTarget')
    expect(SelectCodexAccountForTargetParams.safeParse(params).success).toBe(true)
  })

  it('refuses a remote Claude WSL system-default select instead of clearing the host slot', async () => {
    await expect(
      selectClaudeProviderAccount(remote, { accountId: null, runtime: 'wsl', wslDistro: 'Ubuntu' })
    ).rejects.toThrow(/WSL lane/)
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})
