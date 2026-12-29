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
import { notificationIdentity } from './is-snoozed-finish'
import { holdWake, pendingWakes, type PendingWake } from './pending-thread-wakes'

type Write = {
  revision: number
  cleared: boolean
  lifetime?: AbortSignal
  sent: Promise<void>
  stopRetry?: () => void
}
const pending = new Map<string, Write>()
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

function hostPane(record: SavedThread): string {
  return record.chat ? record.pane : toHostSessionPaneKey(record.boundPane ?? record.pane)
}

export function phonePaneKey(record: SavedThread, directHosts?: DirectHosts): string {
  return JSON.stringify([directHosts?.get(record.host) ?? record.host, hostPane(record)])
}

export function syncPhoneSnooze(
  profile: string | null,
  record: SavedThread,
  active: boolean,
  directHosts?: DirectHosts
): void {
  const { host, snoozedUntil: until } = record
  if (!until) {
    return
  }
  queue(
    profile,
    { host, pane: hostPane(record), until, revision: record.snoozeChangedAt ?? until },
    active ? record : undefined,
    directHosts
  )
}

export function replayThreadWakes(profile: string): void {
  for (const wake of pendingWakes(profile)) {
    queue(profile, wake)
  }
}

/** Serialize writes per host pane. Only the latest desired state retries on reconnect. */
function queue(
  profile: string | null,
  change: Pick<PendingWake, 'host' | 'pane' | 'until' | 'revision'> &
    Partial<Pick<PendingWake, 'pairing' | 'environment'>>,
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
  const key = JSON.stringify([profile, directHosts?.get(host) ?? host, pane])
  const version = change.pairing ?? (id ? getRuntimeEnvironmentRevision(id) : undefined)
  if (change.environment !== undefined && change.environment !== id) {
    return
  }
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
      ? holdWake(profile, { host, pane, until, revision, pairing: version, environment: id })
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
    revision,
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
    await callRuntimeRpc(pairing.target, 'notifications.setThreadSnooze', params(), {
      background: true,
      wake: false,
      paramsForStatus: params,
      beforeSend: () => {
        if (!current() || (machine && !machine.isProven())) {
          throw new Error('Thread snooze was superseded.')
        }
      }
    })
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
