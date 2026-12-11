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
}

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
      record,
      now: options.now()
    })
    if (!decision.allow) {
      return { kind: 'denied' as const, decision }
    }
    const saved = await writeMuseProbeAccountRecord(stateDir, accountKey, {
      ...record,
      inFlightUntilMs: startedAt + MUSE_PROBE_TIMEOUT_MS,
      lastProbeStartedAtMs: startedAt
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
      accountKey: options.environmentKey
    })
    if (!environment.ok) {
      await cancelMuseProbeLedgerStart(
        options.stateDir,
        options.accountKey,
        options.startedAt,
        account.value.record
      )
      return { ok: false as const }
    }
    if (environment.value.kind !== 'started') {
      await cancelMuseProbeLedgerStart(
        options.stateDir,
        options.accountKey,
        options.startedAt,
        account.value.record
      )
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
): Promise<void> {
  for (const { key, record } of records) {
    await cancelMuseProbeLedgerStart(stateDir, key, startedAt, record)
  }
}

export async function cancelMuseProbeLedgerStart(
  stateDir: string,
  accountKey: string,
  startedAt: number,
  record: MuseProbeAccountRecord
): Promise<void> {
  await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    const current = await readMuseProbeAccountRecord(stateDir, accountKey)
    if (current?.lastProbeStartedAtMs === startedAt) {
      await writeMuseProbeAccountRecord(stateDir, accountKey, {
        ...current,
        inFlightUntilMs: record.inFlightUntilMs,
        lastProbeStartedAtMs: record.lastProbeStartedAtMs
      })
    }
  })
}

async function completeMuseProbeLedger(
  stateDir: string,
  accountKey: string,
  completedAt: number,
  failureError: string | null
): Promise<void> {
  await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    const current = await readMuseProbeAccountRecord(stateDir, accountKey)
    if (!current) {
      return
    }
    await writeMuseProbeAccountRecord(stateDir, accountKey, {
      ...current,
      inFlightUntilMs: null,
      lastProbeCompletedAtMs: completedAt,
      ...(failureError === null
        ? { lastProbeSucceededAtMs: completedAt, consecutiveFailures: 0, lastError: null }
        : {
            consecutiveFailures: current.consecutiveFailures + 1,
            lastFailureAtMs: completedAt,
            lastError: failureError
          })
    })
  })
}

export async function completeMuseProbeLedgers(
  stateDir: string,
  keys: string[],
  completedAt: number,
  failureError: string | null
): Promise<void> {
  for (const key of keys) {
    await completeMuseProbeLedger(stateDir, key, completedAt, failureError)
  }
}
