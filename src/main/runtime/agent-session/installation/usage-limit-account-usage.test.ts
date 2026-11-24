import { expect, it } from 'vitest'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { usageLimitAccountSources } from './usage-limit-account-usage'

it.each([
  ['profile:acct', 'subscription'],
  ['system', 'non-subscription']
])('bills a %s launch beside a shell token as %s', async (provenance, billing) => {
  const home = join(tmpdir(), 'orca-usage-limit-account-fixture')
  const sources = usageLimitAccountSources({
    rateLimits: () => ({
      usageReadingAccount: () => ({ home, provenance }),
      usageReading: () => null,
      requestUsageReading: () => true
    }),
    settings: () => ({}),
    shellEnvironment: async () => ({ ANTHROPIC_AUTH_TOKEN: 'shell-token' }),
    shellEnvironmentRevision: () => 1,
    claudeLaunchEnv: () => ({}),
    processEnvironment: {}
  })
  const usage = await sources.accountUsage('claude', { variable: 'CLAUDE_CONFIG_DIR', path: home })
  expect(JSON.parse(usage?.scope ?? '[]')[1]).toBe(billing)
})
