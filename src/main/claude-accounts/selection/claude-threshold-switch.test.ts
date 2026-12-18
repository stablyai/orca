import { describe, expect, it, vi } from 'vitest'
import { indexAccountUsageObservations } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { createClaudeThresholdSwitch } from './claude-threshold-switch'

const reading = (usedPercent: number, accountId: string, runtime = 'host') =>
  ({
    updatedAt: 1000,
    session: { usedPercent },
    weekly: null,
    usageMetadata: { readingAccount: { accountId, runtime, wslDistro: null } }
  }) as unknown as ProviderRateLimits

function setup() {
  const pickNext = vi.fn().mockResolvedValue({ id: 'b', label: 'b' })
  const select = vi.fn().mockResolvedValue({ activeAccountId: 'b' })
  const listener = createClaudeThresholdSwitch({
    getSettings: () =>
      ({
        automaticAccountSwitching: true,
        claudeAccountSwitchThreshold: 90,
        claudeManagedAccounts: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
        activeClaudeManagedAccountId: 'a'
      }) as never,
    rateLimits: {
      cachedAccountUsage: () =>
        indexAccountUsageObservations(null, [{ accountId: 'c', rateLimits: reading(95, 'c') }])
    } as never,
    claudeAccounts: { selectHostAccountIfIdle: select },
    pickNext,
    now: () => 1000
  })
  const emit = (used: number, accountId = 'a', runtime = 'host'): void =>
    listener({ claude: reading(used, accountId), claudeTarget: { runtime } } as never)
  return { emit, pickNext, select }
}

describe('createClaudeThresholdSwitch', () => {
  it('switches at the threshold, skipping accounts already over it', async () => {
    const { emit, pickNext, select } = setup()
    emit(90)
    await vi.waitFor(() => expect(select).toHaveBeenCalledWith('b', expect.any(Function)))
    expect(pickNext.mock.calls[0][0].settings.claudeManagedAccounts).toEqual([
      { id: 'a' },
      { id: 'b' }
    ])
  })

  it('stays below the threshold and ignores WSL or another account reading', () => {
    const { emit, pickNext } = setup()
    emit(89)
    emit(99, 'a', 'wsl')
    emit(99, 'b')
    expect(pickNext).not.toHaveBeenCalled()
  })
})
