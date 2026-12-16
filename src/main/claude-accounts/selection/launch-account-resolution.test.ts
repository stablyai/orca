import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { PluginHookChainOutcome } from '../../../shared/plugins/workers/plugin-hook-chain'
import {
  PluginHookDeniedError,
  setPluginHookRunner
} from '../../plugins/hooks/plugin-hook-dispatch'
import { AGENT_ACCOUNT_ROSTER_MAX } from '../../../shared/plugins/events/plugin-hook-payloads'
import {
  LaunchAccountRefusedError,
  LaunchAccountRosterTooLargeError,
  resolveLaunchAccount
} from './launch-account-resolution'

function account(id: string, email: string): ClaudeManagedAccount {
  return {
    id,
    email,
    managedAuthPath: `/tmp/${id}`,
    authMethod: 'subscription-oauth',
    createdAt: 1,
    updatedAt: 1,
    lastAuthenticatedAt: 1
  }
}

const settings = {
  claudeManagedAccounts: [account('a1', 'work@example.com'), account('a2', 'home@example.com')]
}
const base = { agent: 'claude', workspaceId: 'ws-1' }

function installHook(run: (payload: Record<string, unknown>) => PluginHookChainOutcome): void {
  setPluginHookRunner({
    wants: (event) => event === 'agent.account.resolve',
    run: async (_event, payload) =>
      run(
        typeof payload === 'object' && payload !== null
          ? Object.fromEntries(Object.entries(payload))
          : {}
      )
  })
}

describe('resolveLaunchAccount', () => {
  afterEach(() => setPluginHookRunner(null))

  it('follows the host with no plugin, and with a plugin that names no account', async () => {
    expect(await resolveLaunchAccount(base, settings)).toBeNull()
    installHook((payload) => ({ kind: 'continue', payload }))
    expect(await resolveLaunchAccount(base, settings)).toBeNull()
  })

  it('lets a plugin pick the account, and hands it the saved accounts and the project', async () => {
    const seen: Record<string, unknown>[] = []
    installHook((payload) => {
      seen.push(payload)
      return {
        kind: 'continue',
        payload: { ...payload, account: 'home@example.com' }
      }
    })
    const resolved = await resolveLaunchAccount(
      { ...base, workspaceId: 'repo-9::/tmp/w' },
      { ...settings, activeClaudeManagedAccountId: 'a1' }
    )
    expect(resolved).toEqual({
      kind: 'managed',
      accountId: 'a2',
      source: 'plugin'
    })
    expect(seen).toEqual([
      {
        agent: 'claude',
        workspaceId: 'repo-9::/tmp/w',
        repoId: 'repo-9',
        accounts: [
          { id: 'a1', email: 'work@example.com', current: true },
          { id: 'a2', email: 'home@example.com', current: false }
        ]
      }
    ])
  })

  it('refuses an account removed while the hook ran, and a WSL-only account', async () => {
    installHook((payload) => ({ kind: 'continue', payload: { ...payload, account: 'a1' } }))
    await expect(
      resolveLaunchAccount(base, settings, () => ({
        claudeManagedAccounts: [account('a2', 'home@example.com')]
      }))
    ).rejects.toBeInstanceOf(LaunchAccountRefusedError)
    const wsl = { ...account('w1', 'wsl@example.com'), managedAuthRuntime: 'wsl' as const }
    installHook((payload) => ({ kind: 'continue', payload: { ...payload, account: 'w1' } }))
    await expect(
      resolveLaunchAccount(base, { claudeManagedAccounts: [wsl] })
    ).rejects.toBeInstanceOf(LaunchAccountRefusedError)
  })

  it('refuses when the plugin names an account that does not exist, or two', async () => {
    installHook((payload) => ({
      kind: 'continue',
      payload: { ...payload, account: 'ghost' }
    }))
    await expect(resolveLaunchAccount(base, settings)).rejects.toThrow(/plugin account "ghost"/)
    installHook((payload) => ({
      kind: 'continue',
      payload: { ...payload, account: 'same@example.com' }
    }))
    await expect(
      resolveLaunchAccount(base, {
        claudeManagedAccounts: [
          account('a1', 'same@example.com'),
          account('a2', 'same@example.com')
        ]
      })
    ).rejects.toBeInstanceOf(LaunchAccountRefusedError)
  })

  it('follows the host when the hook breaks, and refuses when it denies', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setPluginHookRunner({
      wants: () => true,
      run: async () => {
        throw new Error('worker crashed')
      }
    })
    expect(await resolveLaunchAccount(base, settings)).toBeNull()
    installHook(() => ({
      kind: 'deny',
      pluginKey: 'gate',
      reason: 'no data-class account'
    }))
    await expect(resolveLaunchAccount(base, settings)).rejects.toBeInstanceOf(PluginHookDeniedError)
    warn.mockRestore()
  })

  it('refuses an email shared by a host account and a WSL-only account', async () => {
    const wsl = { ...account('w1', 'same@example.com'), managedAuthRuntime: 'wsl' as const }
    installHook((payload) => ({
      kind: 'continue',
      payload: { ...payload, account: 'same@example.com' }
    }))
    await expect(
      resolveLaunchAccount(base, {
        claudeManagedAccounts: [account('a1', 'same@example.com'), wsl]
      })
    ).rejects.toBeInstanceOf(LaunchAccountRefusedError)
  })

  it('refuses a display name that moved to another account while the hook was pending', async () => {
    installHook((payload) => ({ kind: 'continue', payload: { ...payload, account: 'Work' } }))
    const named = (id: string) => ({
      ...settings,
      managedAccountDisplayNames: { claude: { [id]: 'Work' } }
    })
    await expect(resolveLaunchAccount(base, named('a1'), () => named('a2'))).rejects.toBeInstanceOf(
      LaunchAccountRefusedError
    )
    expect(await resolveLaunchAccount(base, named('a1'), () => named('a1'))).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'plugin'
    })
  })

  it('refuses the launch, fail closed, when the roster is larger than the hook can carry', async () => {
    installHook((payload) => ({ kind: 'continue', payload: { ...payload, account: 'system' } }))
    const roster = (count: number) => ({
      claudeManagedAccounts: Array.from({ length: count }, (_, i) =>
        account(`id${i}`, `u${i}@x.io`)
      )
    })
    expect(await resolveLaunchAccount(base, roster(AGENT_ACCOUNT_ROSTER_MAX))).toEqual({
      kind: 'system',
      source: 'plugin'
    })
    await expect(
      resolveLaunchAccount(base, roster(AGENT_ACCOUNT_ROSTER_MAX + 1))
    ).rejects.toBeInstanceOf(LaunchAccountRosterTooLargeError)
  })
})
