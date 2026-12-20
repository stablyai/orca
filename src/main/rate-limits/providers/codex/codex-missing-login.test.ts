import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readingNeedsSignIn } from '../../../../shared/agent-usage/rate-limits/usage-sign-out'
import { fetchCodexRateLimits } from './codex-fetcher'

it('attributes a missing Codex login to the saved account even though usage is unavailable', async () => {
  const codexHomePath = mkdtempSync(join(tmpdir(), 'codex-signed-out-'))
  try {
    const reading = await fetchCodexRateLimits({
      codexHomePath,
      readingAccount: { accountId: 'work', runtime: 'host', wslDistro: null }
    })
    expect(readingNeedsSignIn(reading)).toBe(true)
    expect(reading.usageMetadata?.authFailureAccount).toEqual({
      accountId: 'work',
      runtime: 'host',
      wslDistro: null
    })
  } finally {
    rmSync(codexHomePath, { recursive: true, force: true })
  }
})
