import type { ProviderRateLimits } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { MuseQuotaProbeSettings } from '../../../../shared/agent-usage/rate-limits/muse-quota-probe-settings'
import { withMuseProbeAccountGuard } from './muse-probe-account-guard'
import {
  evaluateMuseProbeEligibility,
  readMuseProbeAccountRecord,
  writeMuseProbeAccountRecord,
  type MuseProbeAccountRecord
} from './muse-probe-policy'
import { MUSE_PROBE_TIMEOUT_MS } from './muse-serve-probe'

type StartLedgerOptions = {
  stateDir: string
  accountKey: string
  startedAt: number
  signal?: AbortSignal
  readOnly: ProviderRateLimits
  settings: MuseQuotaProbeSettings
  allowProbe: boolean
  env: NodeJS.ProcessEnv
  now: () => number
  environmentOnly?: boolean
}

export const MUSE_PROBE_PENDING_ERROR = 'Muse quota probe completion was not recorded.'

function startMuseProbeLedger(options: StartLedgerOptions) {
  const { stateDir, accountKey, startedAt, signal } = options
  return withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    if (signal?.aborted) {
      return { kind: 'cancelled' as const }
    }
    const record = await readMuseProbeAccountRecord(stateDir, accountKey)
    if (!record) {
      return { kind: 'unavailable' as const }
    }
    const decision = evaluateMuseProbeEligibility({
      readOnly: options.readOnly,
      settings: options.settings,
      allowProbe: options.allowProbe,
      env: options.env,
      record: options.environmentOnly ? { ...record, consecutiveFailures: 0 } : record,
      now: options.now()
    })
    if (!decision.allow) {
      return { kind: 'denied' as const, decision }
    }
    const saved = await writeMuseProbeAccountRecord(stateDir, accountKey, {
      ...record,
      inFlightUntilMs: startedAt + MUSE_PROBE_TIMEOUT_MS,
      lastProbeStartedAtMs: startedAt,
      consecutiveFailures: record.consecutiveFailures + 1,
      lastError: MUSE_PROBE_PENDING_ERROR
    })
    return saved ? { kind: 'started' as const, record } : { kind: 'unavailable' as const }
  })
}

export async function startMuseProbeLedgers(
  options: StartLedgerOptions & { environmentKey: string }
) {
  const account = await startMuseProbeLedger(options)
  if (!account.ok) {
    return { ok: false as const }
  }
  if (account.value.kind !== 'started') {
    return { ok: true as const, value: account.value }
  }
  const records = [{ key: options.accountKey, record: account.value.record }]
  if (options.accountKey !== options.environmentKey) {
    const environment = await startMuseProbeLedger({
      ...options,
      accountKey: options.environmentKey,
      environmentOnly: true
    })
    if (!environment.ok) {
      await cancelMuseProbeLedgers(options.stateDir, options.startedAt, records)
      return { ok: false as const }
    }
    if (environment.value.kind !== 'started') {
      const rolledBack = await cancelMuseProbeLedgers(options.stateDir, options.startedAt, records)
      if (!rolledBack) {
        return { ok: false as const }
      }
      return { ok: true as const, value: environment.value }
    }
    records.push({ key: options.environmentKey, record: environment.value.record })
  }
  return { ok: true as const, value: { kind: 'started' as const, records } }
}

export async function cancelMuseProbeLedgers(
  stateDir: string,
  startedAt: number,
  records: { key: string; record: MuseProbeAccountRecord }[]
): Promise<boolean> {
  let success = true
  for (const { key, record } of records) {
    let rolledBack = false
    for (let attempt = 0; attempt < 3 && !rolledBack; attempt += 1) {
      rolledBack = await cancelMuseProbeLedgerStart(stateDir, key, startedAt, record)
    }
    success &&= rolledBack
  }
  return success
}

export async function cancelMuseProbeLedgerStart(
  stateDir: string,
  accountKey: string,
  startedAt: number,
  record: MuseProbeAccountRecord
): Promise<boolean> {
  const guarded = await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    const current = await readMuseProbeAccountRecord(stateDir, accountKey)
    if (!current) {
      return false
    }
    if (current?.lastProbeStartedAtMs === startedAt) {
      return writeMuseProbeAccountRecord(stateDir, accountKey, {
        ...current,
        inFlightUntilMs: record.inFlightUntilMs,
        lastProbeStartedAtMs: record.lastProbeStartedAtMs,
        ...(current.lastFailureAtMs === record.lastFailureAtMs &&
        current.lastError === MUSE_PROBE_PENDING_ERROR
          ? {
              consecutiveFailures: record.consecutiveFailures,
              lastFailureAtMs: record.lastFailureAtMs,
              lastError: record.lastError
            }
          : current.lastError === MUSE_PROBE_PENDING_ERROR
            ? { consecutiveFailures: Math.max(0, current.consecutiveFailures - 1), lastError: null }
            : {})
      })
    }
    return true
  })
  return guarded.ok && guarded.value
}

async function completeMuseProbeLedger(
  stateDir: string,
  accountKey: string,
  completedAt: number,
  failureError: string | null,
  previous?: MuseProbeAccountRecord
): Promise<boolean> {
  const guarded = await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    const current = await readMuseProbeAccountRecord(stateDir, accountKey)
    if (!current) {
      return false
    }
    if (current.inFlightUntilMs === null && current.lastProbeCompletedAtMs === completedAt) {
      return true
    }
    return writeMuseProbeAccountRecord(stateDir, accountKey, {
      ...current,
      inFlightUntilMs: null,
      lastProbeCompletedAtMs: completedAt,
      ...(previous
        ? current.lastError === MUSE_PROBE_PENDING_ERROR
          ? {
              consecutiveFailures: Math.max(0, current.consecutiveFailures - 1),
              lastError:
                current.lastFailureAtMs === previous.lastFailureAtMs ? previous.lastError : null
            }
          : {}
        : failureError === null
          ? { lastProbeSucceededAtMs: completedAt, consecutiveFailures: 0, lastError: null }
          : {
              consecutiveFailures:
                current.lastError === MUSE_PROBE_PENDING_ERROR
                  ? current.consecutiveFailures
                  : current.consecutiveFailures + 1,
              lastFailureAtMs: Math.max(completedAt, current.lastFailureAtMs ?? completedAt),
              lastError: failureError
            })
    })
  })
  return guarded.ok && guarded.value
}

export async function completeUnverifiedMuseProbeLedgers(
  stateDir: string,
  records: { key: string; record: MuseProbeAccountRecord }[],
  completedAt: number
): Promise<string[]> {
  const failed: string[] = []
  for (const { key, record } of records) {
    if (!(await completeMuseProbeLedger(stateDir, key, completedAt, null, record))) {
      failed.push(key)
    }
  }
  return failed
}

export async function completeMuseProbeLedgers(
  stateDir: string,
  keys: string[],
  completedAt: number,
  failureError: string | null
): Promise<string[]> {
  const failed: string[] = []
  for (const key of keys) {
    if (!(await completeMuseProbeLedger(stateDir, key, completedAt, failureError))) {
      failed.push(key)
    }
  }
  return failed
}
