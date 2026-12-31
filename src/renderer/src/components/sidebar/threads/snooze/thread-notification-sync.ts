import { THREAD_SNOOZE_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/mobile-runtime-capabilities'
import { RUNTIME_IDLE_STOPPED_ERROR_CODE } from '#shared/remote-runtime/orcad-lifecycle/orcad-idle-stop-signal'
import type { SetThreadSnoozeRequest } from '#shared/rpc-contract/notifications/notifications-params'
import { toHostSessionPaneKey } from '#shared/workspace-layout/terminal-surface-id'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { structuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  captureRuntimeEnvironmentMachine,
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { isPairingRefusedError, RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { captureRuntimeTargetPairing } from '@/runtime/rpc/environment-revisions/runtime-target-pairing'
import {
  ipcOrRuntimeTargetForHostId,
  runtimeRpcTargetForAuthorityKey
} from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import type { DirectHosts, SavedThread } from '../thread-record'
import { notificationIdentity } from './notification-identity'
import { rereadHostThreads, threadKeeper } from '../host-sync/host-threads'
import { holdWake, pendingWakes, type PendingWake } from './pending-thread-wakes'

type Write = {
  revision: number
  cleared: boolean
  lifetime?: AbortSignal
  sent: Promise<void>
  stopRetry?: () => void
}
const pending = new Map<string, Write>()
/** When the last write of a pane was over. */
const writtenAt = new Map<string, number>()
/** What a choice's revision became on a host that held a later one from a computer with a faster clock. */
const raisedRevisions = new Map<string, { from: number; to: number }>()
/** When a wake still being saved was chosen, by pane; its sync starts only once it is saved. */
const chosenWakes = new Map<string, { revision: number; at: number }>()
const retryable = new Set([
  RUNTIME_IDLE_STOPPED_ERROR_CODE,
  'runtime_manually_disconnected',
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'runtime_timeout',
  'remote_runtime_timeout',
  'runtime_environment_changed',
  'invalid_runtime_response'
])

const writeKey = (
  profile: string | null,
  host: SavedThread['host'],
  pane: string,
  directHosts?: DirectHosts
) => JSON.stringify([profile, directHosts?.get(host) ?? host, pane])

/** Whether what a host said when asked then can lack this window's last word on the snooze. */
export function hostMissesSnooze(
  profile: string | null,
  record: SavedThread,
  askedAt: number,
  directHosts?: DirectHosts
): boolean {
  const key = writeKey(profile, record.host, hostPane(record), directHosts)
  return pending.has(key) || (writtenAt.get(key) ?? 0) >= askedAt
}

function hostPane(record: SavedThread): string {
  return record.chat ? record.pane : toHostSessionPaneKey(record.boundPane ?? record.pane)
}

export function phonePaneKey(record: SavedThread, directHosts?: DirectHosts): string {
  return JSON.stringify([directHosts?.get(record.host) ?? record.host, hostPane(record)])
}

function snoozeRevision(record: SavedThread): number | undefined {
  return record.snoozeChangedAt ?? record.snoozedUntil
}

/** Call before saving a wake: another computer may snooze the thread while it saves. Undo it if the save fails. */
export function noteWakeChosen(record: SavedThread, directHosts?: DirectHosts): () => void {
  const key = phonePaneKey(record, directHosts)
  const revision = snoozeRevision(record)
  if (revision !== undefined) {
    chosenWakes.set(key, { revision, at: Date.now() })
  }
  return () => chosenWakes.delete(key)
}

/** Snoozes that ended on their host; telling it so would only blur when and why. */
const endedOnHost = new Set<string>()
const snoozeKey = (record: SavedThread, directHosts?: DirectHosts) =>
  JSON.stringify([phonePaneKey(record, directHosts), snoozeRevision(record)])

export function noteHostSnooze(
  before: SavedThread,
  after: SavedThread,
  directHosts?: DirectHosts
): void {
  if (before.snoozedUntil !== undefined && after.snoozedUntil !== before.snoozedUntil) {
    endedOnHost.add(snoozeKey(before, directHosts))
  }
}

export function syncPhoneSnooze(
  profile: string | null,
  record: SavedThread,
  active: boolean,
  directHosts?: DirectHosts
): void {
  const { host, snoozedUntil: until } = record
  const isHosts = active ? record.snoozeFromHost : endedOnHost.has(snoozeKey(record, directHosts))
  if (!until || isHosts) {
    return
  }
  const revision = snoozeRevision(record) ?? until
  const wake = active ? undefined : chosenWakes.get(phonePaneKey(record, directHosts))
  const chosenAt = wake?.revision === revision ? wake.at : undefined
  queue(
    profile,
    { host, pane: hostPane(record), until, revision, chosenAt },
    active ? record : undefined,
    directHosts
  )
}

export function replayThreadWakes(profile: string): void {
  for (const wake of pendingWakes(profile)) {
    queue(profile, wake)
  }
}

function hostRevision(key: string, revision: number): number {
  const raised = raisedRevisions.get(key)
  return raised?.from === revision ? raised.to : revision
}

/** Serialize writes per host pane. Only the latest desired state retries on reconnect. */
function queue(
  profile: string | null,
  change: Pick<PendingWake, 'host' | 'pane' | 'until' | 'revision'> &
    Partial<Pick<PendingWake, 'pairing' | 'environment' | 'chosenAt'>>,
  record?: SavedThread,
  directHosts?: DirectHosts
): void {
  const { host, pane, until, revision } = change
  if (isSharedBotHost(host)) {
    return
  }
  const target = runtimeRpcTargetForAuthorityKey(host) ?? ipcOrRuntimeTargetForHostId(host)
  if (!target) {
    return
  }
  const id =
    target.kind === 'environment'
      ? runtimeEnvironmentPairingId(target.environmentId)
      : getPairedWebClientEnvironmentId(useAppStore.getState())
  if (target.kind === 'environment' && !id) {
    return
  }
  const lifetime = id ? runtimeEnvironmentLifetime(id).signal : undefined
  const key = writeKey(profile, host, pane, directHosts)
  const version = change.pairing ?? (id ? getRuntimeEnvironmentRevision(id) : undefined)
  if (change.environment !== undefined && change.environment !== id) {
    return
  }
  // A wake ends a snooze under the snooze's own revision, so only its own time says when it was chosen.
  // Records and wakes saved by earlier versions may not say; those never overrule the host.
  const known = !!record || change.environment !== undefined
  const chosenAt = change.chosenAt ?? (known ? record?.snoozeChangedAt : Date.now())
  const prior = pending.get(key)
  // A late save must not replace a queued wake before the host can enforce its revision.
  if (
    prior &&
    prior.lifetime === lifetime &&
    (prior.revision > revision || (prior.revision === revision && prior.cleared && record))
  ) {
    return
  }
  const release =
    !record && profile && id && version !== undefined && until > Date.now()
      ? holdWake(profile, {
          host,
          pane,
          until,
          revision,
          chosenAt,
          pairing: version,
          environment: id
        })
      : undefined
  prior?.stopRetry?.()
  const write: Write = {
    revision,
    cleared: !record,
    lifetime,
    sent: prior?.sent ?? Promise.resolve()
  }
  pending.set(key, write)
  const currentProfile = () => useAppStore.getState().activeOrcaProfileId === profile
  const current = () => pending.get(key) === write && !lifetime?.aborted && currentProfile()
  const params = (): SetThreadSnoozeRequest => ({
    paneKey: pane,
    revision: hostRevision(key, revision),
    clearForMs: record ? undefined : Math.max(0, until - Date.now()),
    snooze:
      record && until > Date.now()
        ? {
            ...notificationIdentity(record),
            remainingMs: Math.max(1, until - Date.now()),
            workerPrompts: record.snoozedWorkers?.flatMap(({ pane, dispatch, prompts }) =>
              prompts ? [{ pane: toHostSessionPaneKey(pane), dispatch, prompts }] : []
            )
          }
        : null
  })
  const send = async (): Promise<boolean> => {
    if (!current() || isSharedBotHost(host)) {
      return true
    }
    const machine = id ? captureRuntimeEnvironmentMachine(id) : undefined
    const pairing = captureRuntimeTargetPairing(target)
    if (!pairing.isCurrent() || (machine && !machine.isProven())) {
      return false
    }
    if (
      id &&
      version !== undefined &&
      resolveContinuedRuntimeEnvironmentRevision(id, version) !== getRuntimeEnvironmentRevision(id)
    ) {
      return true
    }
    const support = await structuredAgentSessionHostCapabilityState(
      pairing.target,
      THREAD_SNOOZE_RUNTIME_CAPABILITY
    )
    if (support !== 'supported' || !current()) {
      return support === 'unsupported'
    }
    const set = () =>
      callRuntimeRpc(pairing.target, 'notifications.setThreadSnooze', params(), {
        background: true,
        wake: false,
        paramsForStatus: params,
        beforeSend: () => {
          if (!current() || (machine && !machine.isProven())) {
            throw new Error('Thread snooze was superseded.')
          }
        }
      })
    const reply = await set()
    // Clocks differ between computers, ages do not: the younger choice wins.
    if (
      !reply.applied &&
      current() &&
      typeof reply.revision === 'number' &&
      typeof reply.ageMs === 'number' &&
      until > Date.now() &&
      chosenAt !== undefined &&
      Date.now() - chosenAt < reply.ageMs
    ) {
      raisedRevisions.set(key, { from: revision, to: reply.revision + 1 })
      await set()
    }
    return true
  }
  let delay = 1000
  const run = async (): Promise<void> => {
    const done = await send().catch(
      (error: unknown) =>
        error instanceof RuntimeRpcCallError &&
        (!retryable.has(error.code) || isPairingRefusedError(error))
    )
    if (pending.get(key) !== write) {
      return
    }
    const remaining = until - Date.now()
    if (done || !current() || remaining <= 0) {
      pending.delete(key)
      writtenAt.set(key, Date.now())
      rereadHostThreads(threadKeeper(directHosts?.get(host) ?? host))
      if ((done && currentProfile()) || lifetime?.aborted || remaining <= 0) {
        release?.()
      }
      return
    }
    const retry = () => {
      write.stopRetry?.()
      write.sent = run()
    }
    const stop = id ? subscribeRuntimeHostContactRegained(id, retry) : undefined
    const timer = setTimeout(retry, Math.min(remaining, delay))
    delay = Math.min(60_000, delay * 2)
    write.stopRetry = () => {
      stop?.()
      clearTimeout(timer)
      write.stopRetry = undefined
    }
  }
  write.sent = write.sent.then(run)
}
