import { describe, expect, it, vi } from 'vitest'
import { requestZcodeResetCredit } from './zcode-reset-credit'

const REFRESHED_SNAPSHOT = {
  claude: { accounts: [], activeAccountId: null },
  codex: { accounts: [], activeAccountId: null },
  rateLimits: {
    claude: null,
    codex: null,
    claudeTarget: { runtime: 'host', wslDistro: null },
    codexTarget: { runtime: 'host', wslDistro: null },
    inactiveClaudeAccounts: [],
    inactiveCodexAccounts: []
  }
}

describe('requestZcodeResetCredit', () => {
  function reply(result: unknown) {
    return vi.fn().mockResolvedValue({
      id: 'request-1',
      ok: true,
      result,
      _meta: { runtimeId: 'runtime-1' }
    })
  }

  it('sends only the reset type with a 90s timeout and returns the refreshed snapshot', async () => {
    const sendRequest = reply({ snapshot: REFRESHED_SNAPSHOT })

    await expect(requestZcodeResetCredit({ sendRequest }, 'FIVE_HOUR')).resolves.toEqual(
      REFRESHED_SNAPSHOT
    )
    expect(sendRequest).toHaveBeenCalledWith(
      'accounts.consumeZcodeResetCredit',
      { resetType: 'FIVE_HOUR' },
      { timeoutMs: 90_000 }
    )
  })

  it('surfaces the host sentence and refuses a reply without a snapshot', async () => {
    const lost = vi.fn().mockRejectedValue(new Error('gateway 502'))
    await expect(requestZcodeResetCredit({ sendRequest: lost }, 'FIVE_HOUR')).rejects.toThrow(
      'gateway 502'
    )

    await expect(
      requestZcodeResetCredit({ sendRequest: reply({ used: true }) }, 'FIVE_HOUR')
    ).rejects.toThrow('Invalid reset response from host')
    await expect(
      requestZcodeResetCredit({ sendRequest: reply(null) }, 'FIVE_HOUR')
    ).rejects.toThrow('Invalid reset response from host')
  })
})
