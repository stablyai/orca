import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import type { CodexManagedAccount } from '../../../shared/agent-accounts/managed-account-types'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import {
  createManagedAuth,
  encodeJwtPart
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'
const NOW = 1_800_000_000_000
const HOUR = 60 * 60_000

function codexSubscription(email: string, accountId: string): string {
  const idToken = [
    encodeJwtPart({ alg: 'none', typ: 'JWT' }),
    encodeJwtPart({
      email,
      'https://api.openai.com/auth': { workspace_account_id: `ws-${accountId}` }
    }),
    ''
  ].join('.')
  return JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      account_id: `provider-${accountId}`,
      access_token: 'fixture-access',
      refresh_token: 'fixture-refresh',
      id_token: idToken
    }
  })
}

export function makeCodexFixture(root: string, ids: readonly string[], sourceHome?: string) {
  installFakeAppEnvironment({ getPath: () => root })
  const accounts: CodexManagedAccount[] = ids.map((id) => ({
    id,
    email: `${id}@example.test`,
    managedHomePath: createManagedAuth(root, id, codexSubscription(`${id}@example.test`, id)),
    providerAccountId: `provider-${id}`,
    workspaceAccountId: `ws-${id}`,
    workspaceLabel: null,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    lastAuthenticatedAt: NOW - HOUR
  }))
  const rolloutDir = join(sourceHome ?? accounts[0].managedHomePath, 'sessions', '2026', '12', '07')
  mkdirSync(rolloutDir, { recursive: true })
  const transcriptPath = join(rolloutDir, 'rollout-2026-12-07T00-00-00-fixture.jsonl')
  writeFileSync(transcriptPath, '{}\n')
  const settings = {
    ...getDefaultSettings(root),
    automaticAccountSwitching: true,
    codexManagedAccounts: accounts,
    activeCodexManagedAccountId: ids[0],
    activeCodexManagedAccountIdsByRuntime: { host: ids[0], wsl: {} },
    providerAccountOrder: { codex: [...ids] }
  }
  return { settings, accounts, transcriptPath }
}

export const makeWeeklyReading = (
  provider: 'claude' | 'codex',
  at: { id: string; usedPercent: number; resetsAt: number; updatedAt: number }
) => ({
  provider,
  status: 'ok' as const,
  error: null,
  session: null,
  weekly: {
    usedPercent: at.usedPercent,
    windowMinutes: 10080,
    resetsAt: at.resetsAt,
    resetDescription: null
  },
  updatedAt: at.updatedAt,
  usageMetadata: {
    readingAccount: { accountId: at.id, runtime: 'host' as const, wslDistro: null }
  }
})

export const makeLimitFailure = (provider: 'claude' | 'codex', resetsAt: number, weekly: boolean) =>
  agentSessionFailureFact('usageLimitReached', {
    usageLimit: !weekly
      ? { resetsAt }
      : {
          resetsAt,
          window: 'weekly',
          blockers: [
            provider === 'claude'
              ? { provider, scope: '7d', resetsAt }
              : { provider, scope: 'window', minutes: 10080, resetsAt }
          ]
        }
  })
