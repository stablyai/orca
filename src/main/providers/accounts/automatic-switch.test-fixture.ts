import { agentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { installFakeAppEnvironment } from '../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import type { ProviderRateLimits } from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth
} from '../../codex-accounts/runtime-home/runtime-home-service-test-harness'

/** Signed-in Codex accounts with their homes under `root`. */
export function makeCodexAccounts(root: string, ids: readonly string[]) {
  installFakeAppEnvironment({ getPath: () => root })
  return ids.map((id) => {
    const email = `${id}@example.test`
    const home = createManagedAuth(root, id, createCodexAuthJson(email, id, 'fixture-refresh'))
    return createCodexAccountRecord(id, email, id, home)
  })
}

type Window = readonly [usedPercent: number, resetsAt: number]
const window = (windowMinutes: number, at?: Window) =>
  at ? { usedPercent: at[0], windowMinutes, resetsAt: at[1], resetDescription: null } : null

export const makeReading = (
  provider: 'claude' | 'codex',
  accountId: string,
  at: { session?: Window; weekly?: Window; updatedAt: number; signedOutAt?: number }
): ProviderRateLimits => ({
  provider,
  status: at.signedOutAt ? 'error' : 'ok',
  error: at.signedOutAt ? 'sign in required' : null,
  session: window(300, at.session),
  weekly: window(10_080, at.weekly),
  updatedAt: at.updatedAt,
  usageMetadata: {
    readingAccount: { accountId, runtime: 'host', wslDistro: null },
    ...(at.signedOutAt && { signedOutAt: at.signedOutAt })
  }
})

export const makeLimitFailure = (
  provider: 'claude' | 'codex',
  resetsAt: number,
  weekly: boolean | '5h' | 'fableWeekly'
) => {
  if (typeof weekly === 'string') {
    return agentSessionFailureFact('usageLimitReached', {
      usageLimit: { resetsAt, blockers: [{ provider: 'claude', scope: weekly, resetsAt }] }
    })
  }
  const blocker =
    provider === 'claude'
      ? { provider, scope: '7d' as const, resetsAt }
      : { provider, scope: 'window' as const, minutes: 10080, resetsAt }
  return agentSessionFailureFact('usageLimitReached', {
    usageLimit: { resetsAt, ...(weekly && { window: 'weekly', blockers: [blocker] }) }
  })
}
