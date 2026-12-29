import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import {
  createCodexAccountRecord,
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
import { hasCodexSubscription } from './next-account-sign-in'

const NOW = 1_800_000_000_000
const DEAD_CUTOFF_SEC = (NOW - 90 * 24 * 60 * 60 * 1000) / 1000
const EMAIL = 'work@example.test'

function subscription(exp: string | number): string {
  const header = encodeJwtPart({ alg: 'none' })
  const identity = encodeJwtPart({
    email: EMAIL,
    'https://api.openai.com/auth': { workspace_account_id: 'provider-a' }
  })
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: 'provider-a',
      access_token: [header, encodeJwtPart({ exp }), ''].join('.'),
      refresh_token: 'fixture-refresh',
      id_token: [header, identity, ''].join('.')
    }
  })
}

it.each([
  { label: 'blank', exp: '', eligible: true },
  { label: 'whitespace', exp: '   ', eligible: true },
  { label: 'zero', exp: 0, eligible: true },
  { label: 'exactly 90 days old', exp: DEAD_CUTOFF_SEC, eligible: true },
  { label: '1s past 90 days old', exp: DEAD_CUTOFF_SEC - 1, eligible: false }
])('access-token expiry $label: eligible=$eligible', async ({ exp, eligible }) => {
  const root = mkdtempSync(join(tmpdir(), 'orca-next-account-expiry-'))
  installFakeAppEnvironment({ getPath: () => root })
  try {
    const home = createManagedAuth(root, 'account-a', subscription(exp))
    const account = createCodexAccountRecord('account-a', EMAIL, 'provider-a', home)
    await expect(hasCodexSubscription(account, NOW)).resolves.toBe(eligible)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
