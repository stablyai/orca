import {
  acquireMuseProbeClaimLock,
  type MuseProbeClaimHandle,
  type MuseProbeClaimResult
} from './muse-probe-claim-lock'

export async function releaseMuseProbeClaims(
  claim: MuseProbeClaimHandle,
  attempt = 0
): Promise<void> {
  if (!(await claim.release().catch(() => false))) {
    if (attempt === 6) {
      console.warn('Muse quota probe claim cleanup is still failing; retrying with backoff.')
    }
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6))
    const timer = setTimeout(() => void releaseMuseProbeClaims(claim, attempt + 1), delay)
    timer.unref?.()
  }
}

export async function releaseMuseProbeClaimsAfterExit(
  claim: MuseProbeClaimHandle,
  exited: Promise<void>
): Promise<void> {
  await exited
  await releaseMuseProbeClaims(claim)
}

export async function acquireMuseProbeClaims(
  stateDir: string,
  environmentKey: string,
  accountKey: string,
  nowMs: number,
  ttlMs: number
): Promise<MuseProbeClaimResult> {
  const environment = await acquireMuseProbeClaimLock(stateDir, environmentKey, nowMs, ttlMs)
  if (!environment.acquired || accountKey === environmentKey) {
    return environment
  }
  const account = await acquireMuseProbeClaimLock(stateDir, accountKey, nowMs, ttlMs)
  if (!account.acquired) {
    await releaseMuseProbeClaims(environment)
    return account
  }
  return {
    acquired: true,
    token: account.token,
    isOwned: async () => (await environment.isOwned()) && (await account.isOwned()),
    renew: async (nextNowMs, nextTtlMs) =>
      (await environment.renew(nextNowMs, nextTtlMs)) &&
      (await account.renew(nextNowMs, nextTtlMs)),
    release: async () => {
      const accountReleased = await account.release()
      const environmentReleased = await environment.release()
      return accountReleased && environmentReleased
    }
  }
}
