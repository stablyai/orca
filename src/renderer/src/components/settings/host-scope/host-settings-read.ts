import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getRuntimeEnvironmentRevision } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import type { HostSettingsReply } from './use-host-setting'

export type HostSettings = { settings: HostSettingsReply }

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
function joinHostSettingsRead(environmentId: string | null): HostSettingsRead {
  const pairingRevision = environmentId ? getRuntimeEnvironmentRevision(environmentId) : undefined
  const key = `${environmentId}@${pairingRevision ?? ''}`
  let read = inFlightReads.get(key)
  if (!read) {
    const started: SharedHostSettingsRead = {
      result: Promise.resolve({ settings: {} }),
      admission: new AbortController(),
      readers: 0,
      sent: false
    }
    started.result = callRuntimeRpc<HostSettings>(
      environmentId ? { kind: 'environment', environmentId } : { kind: 'local' },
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
  environmentId: string | null,
  afterPending = false
): HostSettingsRead {
  const key = `${environmentId}@${(environmentId && getRuntimeEnvironmentRevision(environmentId)) ?? ''}`
  if (!afterPending || !inFlightReads.has(key)) {
    return joinHostSettingsRead(environmentId)
  }
  let held = joinHostSettingsRead(environmentId)
  let released = false
  const reread = (): Promise<HostSettings> => {
    if (released) {
      return Promise.reject(new Error('Host settings read released'))
    }
    held = joinHostSettingsRead(environmentId)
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
