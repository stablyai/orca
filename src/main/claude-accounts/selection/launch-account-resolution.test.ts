import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ClaudeManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import type { PluginHookChainOutcome } from '../../../shared/plugins/workers/plugin-hook-chain'
import {
  PluginHookDeniedError,
  setPluginHookRunner
} from '../../plugins/hooks/plugin-hook-dispatch'
import { LaunchAccountRefusedError, resolveLaunchAccount } from './launch-account-resolution'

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

  it('prefers the launch, then the automation, then the bot, and null with none', async () => {
    expect(await resolveLaunchAccount({ ...base, bot: 'a1', automation: 'a2' }, settings)).toEqual({
      kind: 'managed',
      accountId: 'a2',
      source: 'automation'
    })
    expect(
      await resolveLaunchAccount(
        { ...base, bot: 'a1', automation: 'a2', explicit: 'system' },
        settings
      )
    ).toEqual({ kind: 'system', source: 'launch' })
    expect(await resolveLaunchAccount({ ...base, bot: 'a1' }, settings)).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'bot'
    })
    expect(await resolveLaunchAccount(base, settings)).toBeNull()
  })

  it('lets a plugin pick the account, handing it the bot and its own account', async () => {
    const seen: Record<string, unknown>[] = []
    installHook((payload) => {
      seen.push(payload)
      return { kind: 'continue', payload: { ...payload, account: 'home@example.com' } }
    })
    const resolved = await resolveLaunchAccount({ ...base, botId: 'bot-1', bot: 'a1' }, settings)
    expect(resolved).toEqual({ kind: 'managed', accountId: 'a2', source: 'plugin' })
    expect(seen).toEqual([
      {
        ...base,
        botId: 'bot-1',
        account: 'a1',
        accounts: [
          { id: 'a1', email: 'work@example.com', current: false },
          { id: 'a2', email: 'home@example.com', current: false }
        ]
      }
    ])
  })

  it('does not hook a launch that names its own account', async () => {
    const run = vi.fn()
    setPluginHookRunner({ wants: () => true, run })
    expect(await resolveLaunchAccount({ ...base, explicit: 'a1' }, settings)).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'launch'
    })
    expect(run).not.toHaveBeenCalled()
  })

  it('refuses when the plugin names an account that does not exist', async () => {
    installHook((payload) => ({ kind: 'continue', payload: { ...payload, account: 'ghost' } }))
    await expect(resolveLaunchAccount({ ...base, bot: 'a1' }, settings)).rejects.toThrow(
      /plugin account "ghost"/
    )
  })

  it('refuses a requested account that matches nothing or two, from every source', async () => {
    const twins = {
      claudeManagedAccounts: [account('a1', 'same@example.com'), account('a2', 'same@example.com')]
    }
    for (const request of [
      { explicit: 'ghost' },
      { automation: 'ghost' },
      { bot: 'ghost' },
      { bot: 'same@example.com' }
    ]) {
      await expect(
        resolveLaunchAccount({ ...base, ...request }, request.bot === 'ghost' ? settings : twins)
      ).rejects.toBeInstanceOf(LaunchAccountRefusedError)
    }
  })

  it('follows the host only when nothing was requested, or the record opted into fallback', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await resolveLaunchAccount(base, settings)).toBeNull()
    expect(
      await resolveLaunchAccount({ ...base, bot: 'ghost', fallback: 'host' }, settings)
    ).toBeNull()
    expect(warn).toHaveBeenCalledTimes(1)
    warn.mockRestore()
  })

  it('hands the plugin each account with its last reading, and the project', async () => {
    const seen: Record<string, unknown>[] = []
    installHook((payload) => {
      seen.push(payload)
      return { kind: 'continue', payload }
    })
    const limits = (session: number, weekly: number, updatedAt: number) => ({
      provider: 'claude' as const,
      session: { usedPercent: session, windowMinutes: 300, resetsAt: 5000, resetDescription: null },
      weekly: { usedPercent: weekly, windowMinutes: 10080, resetsAt: 9000, resetDescription: null },
      updatedAt,
      error: null,
      status: 'ok' as const
    })
    await resolveLaunchAccount(
      { ...base, workspaceId: 'repo-9::/tmp/w' },
      { ...settings, activeClaudeManagedAccountId: 'a1' },
      async () => ({
        claude: {
          ...limits(40, 10, 1700),
          usageMetadata: { readingAccount: { accountId: 'a1', runtime: 'host', wslDistro: null } }
        },
        inactiveClaudeAccounts: [
          { accountId: 'a2', rateLimits: limits(90, 70, 1600), updatedAt: 1600, isFetching: false }
        ]
      })
    )
    expect(seen[0]).toMatchObject({
      repoId: 'repo-9',
      accounts: [
        {
          id: 'a1',
          current: true,
          usage: {
            readAt: 1700,
            fiveHour: { usedPercent: 40, resetsAt: 5000 },
            sevenDay: { usedPercent: 10, resetsAt: 9000 }
          }
        },
        {
          id: 'a2',
          current: false,
          usage: {
            readAt: 1600,
            fiveHour: { usedPercent: 90, resetsAt: 5000 },
            sevenDay: { usedPercent: 70, resetsAt: 9000 }
          }
        }
      ]
    })
  })

  it('falls back to the saved account when the hook breaks, and refuses when it denies', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    setPluginHookRunner({
      wants: () => true,
      run: async () => {
        throw new Error('worker crashed')
      }
    })
    expect(await resolveLaunchAccount({ ...base, bot: 'a1' }, settings)).toEqual({
      kind: 'managed',
      accountId: 'a1',
      source: 'bot'
    })
    installHook(() => ({ kind: 'deny', pluginKey: 'gate', reason: 'no data-class account' }))
    await expect(resolveLaunchAccount({ ...base, bot: 'a1' }, settings)).rejects.toBeInstanceOf(
      PluginHookDeniedError
    )
    warn.mockRestore()
  })
})
