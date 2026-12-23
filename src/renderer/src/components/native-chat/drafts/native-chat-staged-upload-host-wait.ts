// Uploads that failed while their host was down say so, and retry once contact with it returns.
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostConnectionStateForEntry } from '@/runtime/hosts/connections/runtime-host-connection-state'
import { subscribeRuntimeHostContactRegained } from '@/runtime/hosts/connections/runtime-host-contact-regained'
import {
  onRuntimeEnvironmentRevisionsPublished,
  runtimeEnvironmentContinuityStamp
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { nativeChatHostOutageKind } from '../host-access/native-chat-host-outage-latch'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatStagedUploadState } from './native-chat-staged-uploads'

type FailedUpload = Extract<NativeChatStagedUploadState, { status: 'failed' }>

const nativeChatStagedUploadWaitsForHost = (st?: NativeChatStagedUploadState): st is FailedUpload =>
  st?.status === 'failed' && st.unreachable === true

/** "Can't reach <host>", for an upload its host could not take. */
export function nativeChatStagedUploadHostUnreachableNotice(environmentId: string): string {
  return translate(
    'auto.store.slices.runtime.status.runtimeHostUnreachableNamed',
    "Can't reach {{hostName}}",
    {
      hostName: selectExecutionHostDisplayLabel(
        useAppStore.getState(),
        toRuntimeExecutionHostId(environmentId)
      )
    }
  )
}

export function failedNativeChatStagedUpload(
  reason: string,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner
): FailedUpload {
  const { environmentId } = owner
  const state = runtimeHostConnectionStateForEntry(readRuntimeHostStatusEntry(environmentId))
  return nativeChatHostOutageKind(state) === null
    ? { status: 'failed', reason, scope, owner }
    : {
        status: 'failed',
        reason: nativeChatStagedUploadHostUnreachableNotice(environmentId),
        scope,
        owner,
        unreachable: true
      }
}

const regainWatches = new Map<string, () => void>()
// A failure is retried once per regain; a second regain before the retry starts would repeat it.
const retried = new WeakSet<FailedUpload>()

function dispatchWaitingUploads(
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  retry: (path: string) => void,
  environmentId: string
): void {
  for (const [path, st] of states) {
    if (
      nativeChatStagedUploadWaitsForHost(st) &&
      st.owner.environmentId === environmentId &&
      !retried.has(st)
    ) {
      retried.add(st)
      retry(path)
    }
  }
  syncNativeChatStagedUploadHostWatches(states, retry)
}

// A relayed host's continuity is decided under its paired machine's id, so its own contact
// marks cannot observe that decision. One watch per paired machine, keyed by continuity stamp:
// the stamp changes on revision bumps and on pending becoming proven at the same revision.
const continuityWatches = new Map<
  string,
  { stop: () => void; stamp: string; environmentIds: Set<string> }
>()

/** Keeps one contact-regained watch per host that uploads wait on, retrying them when it fires. */
export function syncNativeChatStagedUploadHostWatches(
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  retry: (path: string) => void
): void {
  const hosts = new Set<string>()
  for (const st of states.values()) {
    if (nativeChatStagedUploadWaitsForHost(st) && !retried.has(st)) {
      hosts.add(st.owner.environmentId)
    }
  }
  for (const [environmentId, stop] of regainWatches) {
    if (!hosts.has(environmentId)) {
      regainWatches.delete(environmentId)
      stop()
    }
  }
  for (const environmentId of hosts) {
    if (regainWatches.has(environmentId)) {
      continue
    }
    regainWatches.set(
      environmentId,
      subscribeRuntimeHostContactRegained(environmentId, () =>
        dispatchWaitingUploads(states, retry, environmentId)
      )
    )
  }
  const relayedByPairing = new Map<string, Set<string>>()
  for (const environmentId of hosts) {
    const pairingId = pairingEnvironmentId(environmentId)
    if (pairingId !== environmentId) {
      const envIds = relayedByPairing.get(pairingId) ?? new Set<string>()
      relayedByPairing.set(pairingId, envIds.add(environmentId))
    }
  }
  for (const [pairingId, watch] of continuityWatches) {
    const wanted = relayedByPairing.get(pairingId)
    for (const environmentId of watch.environmentIds) {
      if (!wanted?.has(environmentId)) {
        watch.environmentIds.delete(environmentId)
      }
    }
    if (watch.environmentIds.size === 0) {
      continuityWatches.delete(pairingId)
      watch.stop()
    }
  }
  for (const [pairingId, environmentIds] of relayedByPairing) {
    const existing = continuityWatches.get(pairingId)
    if (existing) {
      environmentIds.forEach((environmentId) => existing.environmentIds.add(environmentId))
      continue
    }
    const watch = {
      stop: (): void => {},
      stamp: '',
      environmentIds: new Set(environmentIds)
    }
    watch.stop = onRuntimeEnvironmentRevisionsPublished(() => {
      const stamp = runtimeEnvironmentContinuityStamp(pairingId)
      if (stamp === watch.stamp) {
        return
      }
      watch.stamp = stamp
      for (const environmentId of watch.environmentIds) {
        dispatchWaitingUploads(states, retry, environmentId)
      }
    })
    // Snapshot after subscribing: this whole sync is synchronous, so no publication can slip
    // between the subscription and the baseline stamp.
    watch.stamp = runtimeEnvironmentContinuityStamp(pairingId)
    continuityWatches.set(pairingId, watch)
  }
}
