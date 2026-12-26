import { agentSessionFailureFact } from '#shared/agent-session/failures/agent-session-failure'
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
  resetsAt: number | undefined,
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

const mixedReadings = [
  [10, 99, true],
  [99, 10, true],
  [10, 40, false],
  [10, undefined, true],
  [undefined, 10, true]
] as const

export const retryCases = [
  ['claude', 'both refuse', 99, 2, undefined],
  ['codex', 'b signs out', 99, 2, undefined],
  ['codex', 'new period', 99, 2, undefined],
  ['claude', 'new period', 8, 2, undefined],
  ['codex', 'person picked', 99, 2, undefined],
  ['codex', 'host moved', 99, 3, undefined],
  ['codex', 'fresh chat joins', 99, 2, undefined],
  ['codex', 'upgrade', 50, 2, undefined],
  ...[undefined, 3, 60].flatMap((hours) =>
    mixedReadings.map(
      ([session, weekly, blocked]) =>
        [
          'claude',
          `unnamed limit (${hours ? `${hours}h` : 'no end'}, ${session ?? '-'}/${weekly ?? '-'})`,
          99,
          2,
          { session, weekly, blocked, hours }
        ] as const
    )
  )
] as const
