import { describe, expect, it, vi } from 'vitest'
import type { ProviderRateLimits } from '../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createAntigravityUsageLimitAutoSwitcher,
  pickAntigravityAutoSwitchCandidate
} from './antigravity-auto-switch'
import type { StoredAntigravityAccount } from './native-account-store'
import { AntigravityKeychainAccessError } from './native-macos-credentials'

const NOW = 1_700_000_000_000

function account(id: string, rateLimits?: ProviderRateLimits): StoredAntigravityAccount {
  return {
    id,
    email: `${id}@example.com`,
    subject: `sub-${id}`,
    authMethod: 'oauth-personal',
    credentials: '{}',
    createdAt: NOW - 10_000,
    updatedAt: NOW - 1_000,
    ...(rateLimits
      ? {
          usage: [
            {
              target: { runtime: 'host', wslDistro: null },
              rateLimits
            }
          ]
        }
      : {})
  }
}

function limits(
  buckets: { name: string; usedPercent: number; resetsAt: number | null }[]
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    buckets: buckets.map((bucket) => ({
      ...bucket,
      windowMinutes: 300,
      resetDescription: null
    })),
    updatedAt: NOW - 60_000,
    error: null,
    status: 'ok'
  }
}

describe('pickAntigravityAutoSwitchCandidate', () => {
  it('picks the eligible account with the most remaining headroom and skips exhausted ones', () => {
    const vault = {
      selectedAccountId: 'acc-a',
      accounts: [
        account('acc-a', limits([{ name: 'Gemini', usedPercent: 100, resetsAt: NOW + 3_600_000 }])),
        account('acc-b', limits([{ name: 'Gemini', usedPercent: 100, resetsAt: NOW + 1_800_000 }])),
        account('acc-c', limits([{ name: 'Gemini', usedPercent: 72, resetsAt: NOW + 3_600_000 }])),
        account('acc-d', limits([{ name: 'Gemini', usedPercent: 25, resetsAt: NOW + 3_600_000 }])),
        account('acc-e')
      ]
    }

    const picked = pickAntigravityAutoSwitchCandidate(vault, {
      limitedAccountId: 'acc-a',
      knownLimitedAccountIds: new Set(['acc-a']),
      now: NOW
    })

    expect(picked?.id).toBe('acc-d')
  })

  it('treats expired cached 100% windows as reset and eligible again', () => {
    const vault = {
      selectedAccountId: 'acc-a',
      accounts: [
        account('acc-a'),
        account('acc-b', limits([{ name: 'Gemini', usedPercent: 100, resetsAt: NOW - 1_000 }])),
        account('acc-c', limits([{ name: 'Gemini', usedPercent: 40, resetsAt: NOW + 3_600_000 }]))
      ]
    }

    const picked = pickAntigravityAutoSwitchCandidate(vault, {
      limitedAccountId: 'acc-a',
      knownLimitedAccountIds: new Set(['acc-a']),
      now: NOW
    })

    expect(picked?.id).toBe('acc-b')
  })

  it('falls back to an unread saved account when cached accounts are exhausted', () => {
    const vault = {
      selectedAccountId: 'acc-a',
      accounts: [
        account('acc-a'),
        account('acc-b', limits([{ name: 'Gemini', usedPercent: 100, resetsAt: NOW + 3_600_000 }])),
        account('acc-c')
      ]
    }

    const picked = pickAntigravityAutoSwitchCandidate(vault, {
      limitedAccountId: 'acc-a',
      knownLimitedAccountIds: new Set(['acc-a']),
      now: NOW
    })

    expect(picked?.id).toBe('acc-c')
  })

  it('returns null when every other saved account is already recorded as limited', () => {
    const vault = {
      selectedAccountId: 'acc-a',
      accounts: [account('acc-a'), account('acc-b')]
    }

    const picked = pickAntigravityAutoSwitchCandidate(vault, {
      limitedAccountId: 'acc-a',
      knownLimitedAccountIds: new Set(['acc-a', 'acc-b']),
      now: NOW
    })

    expect(picked).toBeNull()
  })
})

describe('createAntigravityUsageLimitAutoSwitcher', () => {
  it('switches to the best candidate and enforces cooldown against rapid retries', async () => {
    let selected = 'acc-a'
    const selectAccount = vi.fn(async (id: string) => {
      selected = id
    })
    const switcher = createAntigravityUsageLimitAutoSwitcher({
      isEnabled: () => true,
      signInRunning: () => false,
      currentTarget: () => selected,
      readVault: async () => ({
        selectedAccountId: selected,
        accounts: [account('acc-a'), account('acc-b'), account('acc-c')]
      }),
      selectAccount,
      cooldownMs: 30_000
    })

    const first = await switcher.maybeSwitch({
      limitedAccountId: 'acc-a',
      knownLimitedAccountIds: new Set(['acc-a']),
      now: NOW
    })
    expect(first).toBe(true)
    expect(selectAccount).toHaveBeenCalledWith('acc-b')

    const tooSoon = await switcher.maybeSwitch({
      limitedAccountId: 'acc-b',
      knownLimitedAccountIds: new Set(['acc-a', 'acc-b']),
      now: NOW + 5_000
    })
    expect(tooSoon).toBe(false)

    const afterCooldown = await switcher.maybeSwitch({
      limitedAccountId: 'acc-b',
      knownLimitedAccountIds: new Set(['acc-a', 'acc-b']),
      now: NOW + 30_000
    })
    expect(afterCooldown).toBe(true)
    expect(selectAccount).toHaveBeenLastCalledWith('acc-c')
  })

  it('skips when disabled, sign-in is active, or billing identity is not a saved account', async () => {
    let enabled = false
    let signInRunning = false
    const selectAccount = vi.fn(async () => {})
    const switcher = createAntigravityUsageLimitAutoSwitcher({
      isEnabled: () => enabled,
      signInRunning: () => signInRunning,
      currentTarget: () => 'acc-a',
      readVault: async () => ({
        selectedAccountId: 'acc-a',
        accounts: [account('acc-a'), account('acc-b')]
      }),
      selectAccount
    })

    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW
      })
    ).toBe(false)

    enabled = true
    signInRunning = true
    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW
      })
    ).toBe(false)

    signInRunning = false
    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'auth:gemini-api-key',
        knownLimitedAccountIds: new Set(['auth:gemini-api-key']),
        now: NOW
      })
    ).toBe(false)
    expect(selectAccount).not.toHaveBeenCalled()
  })

  it('pauses background retries after a keychain access error until selection moves or setting resets', async () => {
    let enabled = true
    let target = 'acc-a'
    const selectAccount = vi.fn<() => Promise<void>>(async () => {
      throw new AntigravityKeychainAccessError('denied')
    })
    const warn = vi.fn()
    const switcher = createAntigravityUsageLimitAutoSwitcher({
      isEnabled: () => enabled,
      signInRunning: () => false,
      currentTarget: () => target,
      readVault: async () => ({
        selectedAccountId: target,
        accounts: [account('acc-a'), account('acc-b')]
      }),
      selectAccount,
      cooldownMs: 1_000,
      logger: { warn }
    })

    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW
      })
    ).toBe(false)
    expect(selectAccount).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledTimes(1)

    // Even after cooldown, another sweep does not re-prompt the keychain for the same target.
    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW + 60_000
      })
    ).toBe(false)
    expect(selectAccount).toHaveBeenCalledTimes(1)

    // Turning the setting off and back on clears the latch (including via explicit resetKeychainBlock).
    switcher.resetKeychainBlock()
    selectAccount.mockResolvedValueOnce(undefined)
    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW + 62_000
      })
    ).toBe(true)
    expect(selectAccount).toHaveBeenCalledTimes(2)
  })

  it('aborts the switch if auto-switch is disabled while readVault is pending', async () => {
    let enabled = true
    const selectAccount = vi.fn(async () => {})
    const switcher = createAntigravityUsageLimitAutoSwitcher({
      isEnabled: () => enabled,
      signInRunning: () => false,
      currentTarget: () => 'acc-a',
      readVault: async () => {
        enabled = false
        return {
          selectedAccountId: 'acc-a',
          accounts: [account('acc-a'), account('acc-b')]
        }
      },
      selectAccount
    })

    expect(
      await switcher.maybeSwitch({
        limitedAccountId: 'acc-a',
        knownLimitedAccountIds: new Set(['acc-a']),
        now: NOW
      })
    ).toBe(false)
    expect(selectAccount).not.toHaveBeenCalled()
  })
})
