import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { errorMessage } from '#shared/errors/error-message'
import { RemoteServerUpdaterStatusError } from '#shared/remote-runtime/host-updates/remote-server-updater-polling'
import type {
  RemoteServerUpdateEntry as Entry,
  RemoteServerUpdatePhase as Phase,
  RemoteServerUpdateTransport as Transport
} from '#shared/remote-runtime/host-updates/remote-server-update-entry'
import type {
  RemoteOutcomeRendererCounterKey as CounterKey,
  RemoteServerUpdateReason as Reason,
  RemoteServerUpdateSource as Source,
  RemoteUploadFailureCategory as UploadFailure
} from '#shared/telemetry/schemas/telemetry-remote-outcomes-event-schemas'
import { track } from './telemetry'

function readCode(e: unknown) {
  try {
    return e && typeof e === 'object' && 'code' in e ? e.code : undefined
  } catch {}
  return undefined
}
const SENTINELS: Record<string, Reason> = {
  remote_update_status_unavailable: 'status_unavailable',
  remote_update_runtime_changed: 'runtime_changed',
  remote_update_version_mismatch: 'version_mismatch',
  remote_update_updater_timeout: 'updater_timeout',
  remote_update_download_incomplete: 'download_incomplete',
  remote_update_reconnect_timeout: 'reconnect_timeout',
  remote_update_requested_version_unavailable: 'requested_version_unavailable'
}
const STAGE_REASON = new Map<Phase, Reason>([
  ['checking-update', 'check_failed'],
  ['downloading', 'download_failed'],
  ['downloaded', 'install_failed'],
  ['restarting', 'install_failed']
])
export const observeRemoteOutcome = (key: CounterKey) => track('remote_outcome_observed', { key })
const observe = observeRemoteOutcome
const updateSource = (e: Entry): Source =>
  e.managedOverSsh
    ? 'ssh_managed'
    : e.support?.installMode === 'supervised-headless-serve'
      ? 'supervised_orcad'
      : e.support?.installMode === 'interactive'
        ? 'interactive'
        : 'unknown'

export function classifyRemoteServerUpdateErrorReason(e: unknown, p: Phase, mgd: boolean): Reason {
  if (mgd) {
    return 'managed_check_failed'
  }
  try {
    if (e instanceof RemoteServerUpdaterStatusError) {
      if (e.status.messageCode === 'releaseNotReady') {
        return 'release_not_ready'
      }
      if (e.status.failurePhase) {
        return e.status.failurePhase === 'download' ? 'download_failed' : 'install_failed'
      }
    }
    if (isMethodMissing(e, HOSTS_BEFORE.v1_4_153)) {
      return 'status_unavailable'
    }
    const code = readCode(e)
    if (typeof code === 'string' && Object.hasOwn(SENTINELS, code)) {
      return SENTINELS[code]
    }
    const msg = e instanceof Error && typeof e.message === 'string' ? e.message : ''
    if (msg.startsWith('remote_update_')) {
      return Object.hasOwn(SENTINELS, msg) ? SENTINELS[msg] : 'other'
    }
  } catch {}
  return STAGE_REASON.get(p) ?? 'other'
}

export function createRemoteServerUpdateObserver(entry: Entry, base: Transport) {
  const source = updateSource(entry)
  const mgd = Boolean(entry.managedOverSsh)
  let phase: Phase = entry.phase
  let errReason: Reason | null = null
  let mgdCalled = false
  const emit = (result: 'ok' | 'failed' | 'deferred' | 'current', reason: Reason) =>
    track('remote_server_update_result', { source, result, reason })
  const transport: Transport = {
    ...base,
    describeError: (e) => (
      (errReason = classifyRemoteServerUpdateErrorReason(e, phase, mgd)),
      base.describeError?.(e) ?? errorMessage(e)
    ),
    install: (id, o) => ((phase = 'downloaded'), base.install(id, o)),
    ...(base.updateManaged && {
      updateManaged: (id, past) => ((mgdCalled = true), base.updateManaged!(id, past))
    })
  }
  const onSettled = (s: Entry, owned: boolean) => {
    if (mgdCalled || !owned) {
      return
    }
    if (s.phase === 'updated' || s.phase === 'current') {
      emit(s.phase === 'updated' ? 'ok' : 'current', 'none')
    } else if (s.phase === 'waiting') {
      emit('deferred', 'other')
    } else if (s.phase === 'failed') {
      emit('failed', errReason ?? classifyRemoteServerUpdateErrorReason(null, phase, mgd))
    }
  }
  return {
    transport,
    noteProgress: (p: Entry) => void (STAGE_REASON.has(p.phase) && (phase = p.phase)),
    watch: (run: Promise<Entry>, owned: () => boolean) =>
      run.then(
        (s) => (onSettled(s, owned()), s),
        (e: unknown) => {
          if (!mgdCalled && owned()) {
            emit('failed', classifyRemoteServerUpdateErrorReason(e, phase, mgd))
          }
          throw e
        }
      )
  }
}

export function createRemoteBrowserRecoveryTracker(record: (key: CounterKey) => void = observe) {
  let liveId: string | null = null
  let recId: string | null = null
  const settle = (key: CounterKey) => void (recId !== null && ((recId = null), record(key)))
  return {
    reset: () => void (liveId = recId = null),
    onReady: (id: string) => {
      liveId = id
      void (recId !== null && settle(id === recId ? 'browser_ok' : 'browser_page_changed'))
    },
    onDrop: () => void ((recId ??= liveId), (liveId = null)),
    onPageMissing: () => settle('browser_page_missing'),
    onStopped: (e: unknown) => {
      const c = readCode(e)
      const u = c === 'remote_browser_stream_unsupported' || c === 'capability_unsupported'
      settle(
        c === 'forbidden' ? 'browser_refused' : u ? 'browser_unsupported' : 'browser_unavailable'
      )
    },
    onBudgetExhausted: () => settle('browser_retry_exhausted')
  }
}

const REFUSALS: Record<string, UploadFailure> = {
  'old-host': 'old_host',
  'over-limit': 'over_limit',
  missing: 'missing',
  'permission-denied': 'permission_denied'
}
export const remoteUploadRefusalCategory = (k: string | undefined): UploadFailure =>
  k && Object.hasOwn(REFUSALS, k) ? REFUSALS[k] : 'skipped'
export const recordRemoteUploadOutcome = (retry: boolean, o: 'ok' | 'held' | UploadFailure) => {
  if (o === 'ok' || o === 'held') {
    observe(retry ? `upload_retry_${o}` : `upload_${o}`)
    return
  }
  observe(retry ? `upload_retry_${o}` : `upload_initial_${o}`)
}

const stagedRetryById = new Map<string, boolean>()
export const stagedUploadTelemetry = {
  begin: (id: string, prev?: string) => (
    stagedRetryById.set(id, prev === 'failed'),
    prev === 'failed'
  ),
  end: (id: string) => void stagedRetryById.delete(id),
  ok: (cur: boolean, retry: boolean) => void (cur && recordRemoteUploadOutcome(retry, 'ok')),
  failed: (
    cur: boolean,
    retry: boolean,
    next:
      | { status: string; unreachable?: true; retryable?: false; refusalKind?: string }
      | undefined,
    fb: 'prepare_failed' | 'transfer_failed'
  ) => {
    if (cur && next?.status === 'failed') {
      const cat = next.unreachable
        ? 'held'
        : next.retryable === false
          ? remoteUploadRefusalCategory(next.refusalKind)
          : fb
      recordRemoteUploadOutcome(retry, cat)
    }
  },
  stalled: (active: boolean, prev?: { status: string; requestId?: string }) => {
    if (active && prev?.status === 'uploading' && prev.requestId) {
      recordRemoteUploadOutcome(stagedRetryById.get(prev.requestId) ?? false, 'stalled')
    }
  }
}
