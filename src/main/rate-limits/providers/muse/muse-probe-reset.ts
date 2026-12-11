import { withMuseProbeAccountGuard } from './muse-probe-account-guard'
import { readMuseProbeAccountRecord, writeMuseProbeAccountRecord } from './muse-probe-policy'
import { MUSE_PROBE_PENDING_ERROR } from './muse-probe-ledger'

export async function resetMuseProbeFailures(
  stateDir: string,
  key: string,
  observedAt: number,
  now: () => number,
  attempt = 0
): Promise<void> {
  const result = await withMuseProbeAccountGuard(stateDir, key, async () => {
    const record = await readMuseProbeAccountRecord(stateDir, key)
    if (!record) {
      return false
    }
    if (record.lastFailureAtMs !== null && observedAt <= record.lastFailureAtMs) {
      return true
    }
    if (record.lastProbeStartedAtMs !== null && observedAt <= record.lastProbeStartedAtMs) {
      return true
    }
    if (record.inFlightUntilMs !== null && record.inFlightUntilMs > now()) {
      if (record.lastError !== MUSE_PROBE_PENDING_ERROR) {
        return false
      }
      return writeMuseProbeAccountRecord(stateDir, key, {
        ...record,
        consecutiveFailures: 1,
        lastFailureAtMs: observedAt
      })
    }
    if (record.consecutiveFailures === 0) {
      return true
    }
    return writeMuseProbeAccountRecord(stateDir, key, {
      ...record,
      consecutiveFailures: 0,
      lastError: null
    })
  })
  if ((!result.ok || !result.value) && attempt < 6) {
    const timer = setTimeout(
      () => void resetMuseProbeFailures(stateDir, key, observedAt, now, attempt + 1),
      1_000 * 2 ** attempt
    )
    timer.unref?.()
  }
}
