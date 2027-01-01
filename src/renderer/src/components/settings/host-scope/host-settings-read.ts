import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

export type HostSettings = RpcResultByMethod['settings.get']

export const HOST_SETTINGS_TIMEOUT_MS = 15_000
type SharedHostSettingsRead = {
  result: Promise<HostSettings>
  admission: AbortController
  readers: number
  sent: boolean
}
// Rows of one pane mount together; they share one settings.get per host.
const inFlightReads = new Map<string, SharedHostSettingsRead>()

type HostSettingsRead = { result: Promise<HostSettings>; release: () => void }

/** Joins the host's pending settings.get or starts one. `release` (call once) stops a read that
 *  no row waits for any more from reaching the host, unless it was already sent. */
function joinHostSettingsRead(environmentId: string, connectionEpoch?: string): HostSettingsRead {
  const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
  const key = `${environmentId}@${pairingRevision ?? ''}${connectionEpoch ? `/${connectionEpoch}` : ''}`
  let read = inFlightReads.get(key)
  if (!read) {
    const started: SharedHostSettingsRead = {
      result: Promise.resolve({ settings: {} }),
      admission: new AbortController(),
      readers: 0,
      sent: false
    }
    started.result = callRuntimeRpc(
      { kind: 'environment', environmentId },
      'settings.get',
      undefined,
      {
        timeoutMs: HOST_SETTINGS_TIMEOUT_MS,
        expectedEnvironmentPairingRevision: pairingRevision,
        admissionSignal: started.admission.signal,
        beforeSend: () => {
          started.sent = true
        }
      }
    ).finally(() => {
      if (inFlightReads.get(key) === started) {
        inFlightReads.delete(key)
      }
    })
    inFlightReads.set(key, started)
    read = started
  }
  const joined = read
  joined.readers += 1
  return {
    result: joined.result,
    release: () => {
      joined.readers -= 1
      if (joined.readers > 0 || joined.sent) {
        return
      }
      joined.admission.abort()
      if (inFlightReads.get(key) === joined) {
        inFlightReads.delete(key)
      }
    }
  }
}

/** `afterPending`: a retry wants an answer newer than the read already under way. */
export function readHostSettings(
  environmentId: string,
  afterPending = false,
  connectionEpoch?: string
): HostSettingsRead {
  const key = `${environmentId}@${getRuntimeEnvironmentRevision(environmentId) ?? ''}${connectionEpoch ? `/${connectionEpoch}` : ''}`
  if (!afterPending || !inFlightReads.has(key)) {
    return joinHostSettingsRead(environmentId, connectionEpoch)
  }
  let held = joinHostSettingsRead(environmentId, connectionEpoch)
  let released = false
  const reread = (): Promise<HostSettings> => {
    if (released) {
      return Promise.reject(new Error('Host settings read released'))
    }
    held = joinHostSettingsRead(environmentId, connectionEpoch)
    return held.result
  }
  return {
    result: held.result.then(reread, reread),
    release: () => {
      released = true
      held.release()
    }
  }
}

const FAILED_READ_RETRY_MS = 2_000
const FAILED_READ_RETRY_MAX_MS = 60_000
type FailedReadRetry = { rows: Set<() => void>; timer: ReturnType<typeof setTimeout> }
const failedReadRetries = new Map<string, FailedReadRetry>()

/** Calls every row still missing this host's settings together, so each retry is one shared read.
 *  Delays grow while any row waits; the last one to leave stops them. */
export function retryFailedHostSettingsRead(hostKey: string, reread: () => void): () => void {
  const schedule = (delay: number): FailedReadRetry['timer'] =>
    setTimeout(() => {
      const retry = failedReadRetries.get(hostKey)
      if (retry) {
        retry.timer = schedule(Math.min(delay * 2, FAILED_READ_RETRY_MAX_MS))
        retry.rows.forEach((row) => row())
      }
    }, delay)
  const joined = failedReadRetries.get(hostKey) ?? {
    rows: new Set(),
    timer: schedule(FAILED_READ_RETRY_MS)
  }
  failedReadRetries.set(hostKey, joined)
  joined.rows.add(reread)
  return () => {
    joined.rows.delete(reread)
    if (joined.rows.size === 0) {
      clearTimeout(joined.timer)
      failedReadRetries.delete(hostKey)
    }
  }
}
