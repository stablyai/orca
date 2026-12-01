import { describe, expect, it } from 'vitest'
import { AccountsSnapshotSchema } from '../accounts-snapshot'
import { getSystemDefaultProviderUsage } from './usage-selectors'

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
