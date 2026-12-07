import { describe, expect, it } from 'vitest'
import { AccountsSnapshotSchema } from '../accounts-snapshot'
import { getOtherUsageProviders, getSystemDefaultProviderUsage } from './usage-selectors'

function snapshot(
  codexTarget: { runtime: 'host' | 'wsl'; wslDistro: string | null },
  usageMetadata?: unknown
) {
  return AccountsSnapshotSchema.parse({
    claude: { accounts: [], activeAccountId: null },
    codex: {
      accounts: [{ id: 'work', email: 'work@example.com', updatedAt: 1 }],
      activeAccountId: 'work'
    },
    rateLimits: {
      claude: null,
      codex: null,
      codexTarget,
      inactiveClaudeAccounts: [],
      inactiveCodexAccounts: [
        {
          accountId: 'codex-system-default',
          rateLimits: {
            provider: 'codex',
            session: {
              usedPercent: 12,
              windowMinutes: 300,
              resetsAt: null,
              resetDescription: null
            },
            weekly: null,
            updatedAt: 1,
            error: null,
            status: 'ok',
            usageMetadata
          },
          updatedAt: 1,
          isFetching: false
        }
      ]
    }
  })
}

describe('getSystemDefaultProviderUsage', () => {
  it.each([
    {
      label: 'stamped',
      metadata: { readingAccount: { accountId: null, runtime: 'host', wslDistro: null } }
    },
    { label: 'legacy', metadata: undefined }
  ])('shows a $label host System default reading only on a host Codex target', ({ metadata }) => {
    const host = getSystemDefaultProviderUsage(
      snapshot({ runtime: 'host', wslDistro: null }, metadata),
      'codex',
      'work'
    )
    const wsl = getSystemDefaultProviderUsage(
      snapshot({ runtime: 'wsl', wslDistro: 'Ubuntu' }, metadata),
      'codex',
      'work'
    )
    expect(host.limits?.session?.usedPercent).toBe(12)
    expect(wsl.limits).toBeNull()
  })

  it('does not treat a malformed reading stamp under the reserved key as legacy usage', () => {
    const usage = getSystemDefaultProviderUsage(
      snapshot(
        { runtime: 'host', wslDistro: null },
        { readingAccount: { accountId: 'work', runtime: 'moon', wslDistro: null } }
      ),
      'codex',
      'work'
    )

    expect(usage.limits).toBeNull()
  })
})

describe('getOtherUsageProviders', () => {
  it('retains signed-in unavailable providers with unsupportedUsage while hiding signed-out ones', () => {
    const snap = AccountsSnapshotSchema.parse({
      claude: { accounts: [], activeAccountId: null },
      codex: { accounts: [], activeAccountId: null },
      rateLimits: {
        claude: null,
        codex: null,
        inactiveClaudeAccounts: [],
        inactiveCodexAccounts: [],
        grok: {
          provider: 'grok',
          session: null,
          weekly: null,
          updatedAt: 100,
          error: 'Grok usage is not available yet for Grok Build 2.0 sign-ins',
          status: 'unavailable',
          usageMetadata: { unsupportedUsage: true }
        },
        kimi: {
          provider: 'kimi',
          session: null,
          weekly: null,
          updatedAt: 100,
          error: 'Not signed in to Kimi Code',
          status: 'unavailable'
        },
        minimax: {
          provider: 'minimax',
          session: null,
          weekly: null,
          updatedAt: 100,
          error: null,
          status: 'unavailable',
          usageMetadata: { unsupportedUsage: true }
        }
      }
    })

    const others = getOtherUsageProviders(snap)
    expect(others.map((entry) => entry.provider)).toEqual(['grok'])
    expect(others[0]?.error).toBe('Grok usage is not available yet for Grok Build 2.0 sign-ins')
  })
})
