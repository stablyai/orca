import type { NativeChatRuntimeSessionAttachmentOwner } from './native-chat-attachment-owner'
import type {
  AgentSessionAttachmentUploadTarget,
  AgentSessionAttachmentPathUploadResult
} from '../../../../../shared/agent-session/agent-session-attachments'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  AGENT_SESSION_AUDIO_UPLOADS_RUNTIME_CAPABILITY,
  AGENT_SESSION_ATTACHMENT_PIPELINED_UPLOAD_RUNTIME_CAPABILITY,
  AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY
} from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { AGENT_SESSION_ATTACHMENT_STREAM_CAPABILITY } from '../../../../../shared/agent-session/agent-session-attachment-upload-stream'
import { translate } from '@/i18n/i18n'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../../../../shared/agent-session/failures/agent-session-write-notice-copy'
import { useAppStore } from '@/store'
import { runtimeEnvironmentById } from '@/runtime/hosts/runtime-environment-catalog-index'
import { isWslHostRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { relayedWslHostOf } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { readRuntimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  isRuntimeHostContactRevoked,
  lastVerifiedRuntimeStatus
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import { unreachableUploadError } from '@/store/native-chat/drafts/native-chat-staged-upload-failure'
import { nativeChatStagedUploadHostUnreachableNotice } from '@/store/native-chat/drafts/native-chat-staged-upload-host-wait'

function uploadTargetFromStatus(
  owner: NativeChatRuntimeSessionAttachmentOwner,
  status: RuntimeStatus
): AgentSessionAttachmentUploadTarget {
  const pipelinedChunks =
    status.capabilities?.includes(AGENT_SESSION_ATTACHMENT_PIPELINED_UPLOAD_RUNTIME_CAPABILITY) ===
    true
  const streamedUpload = status.capabilities?.includes(AGENT_SESSION_ATTACHMENT_STREAM_CAPABILITY)
  return {
    environmentId: owner.environmentId,
    sessionId: owner.sessionId,
    expectedEnvironmentPairingRevision: owner.pairingRevision,
    expectedEnvironmentRuntimeId: status.runtimeId,
    ...(pipelinedChunks ? { pipelinedChunks: true } : {}),
    ...(streamedUpload ? { streamedUpload: true } : {})
  }
}

function verifiedReadySnapshotStatus(
  owner: NativeChatRuntimeSessionAttachmentOwner
): RuntimeStatus | null {
  const snapshot = readRuntimeHostStatusEntry(owner.environmentId)?.snapshot
  if (
    !snapshot ||
    snapshot.retired ||
    snapshot.verification !== 'verified' ||
    snapshot.transport !== 'ready' ||
    snapshot.pairingRevision !== owner.pairingRevision ||
    !snapshot.status
  ) {
    return null
  }
  return snapshot.status
}

/** Check attachment capability and receiving process before uploading; older hosts need an update, never a client-local path. */
export async function prepareNativeChatSessionAttachmentUpload(
  owner: NativeChatRuntimeSessionAttachmentOwner,
  { recheck, ...options }: { wake?: true; recheck?: boolean } = {}
): Promise<
  | { ok: true; target: AgentSessionAttachmentUploadTarget; audio?: boolean }
  | { ok: false; notice: string }
> {
  let status = recheck ? null : verifiedReadySnapshotStatus(owner)
  try {
    status ??= await callRuntimeRpc<Extract<RpcResultByMethod['status.get'], RuntimeStatus>>(
      { kind: 'environment', environmentId: owner.environmentId },
      'status.get',
      undefined,
      {
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision: owner.pairingRevision,
        ...options
      }
    )
  } catch {
    // Still a failure, never "too old"; the chip says why instead of a raw transport error.
    throw unreachableUploadError(
      nativeChatStagedUploadHostUnreachableNotice(owner.environmentId),
      owner.environmentId
    )
  }
  if (!status.capabilities?.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)) {
    // The same words as any write a server too old for it refuses.
    return {
      ok: false,
      notice: translate(
        'components.native-chat.writeNotice.unsupported',
        AGENT_SESSION_WRITE_NOTICE_COPY.unsupported
      )
    }
  }
  return {
    ok: true,
    target: uploadTargetFromStatus(owner, status),
    audio: status.capabilities.includes(AGENT_SESSION_AUDIO_UPLOADS_RUNTIME_CAPABILITY)
  }
}

/** Upload to the paired chat store; chips own progress display and callers report failures. */
export const uploadNativeChatSessionAttachmentPaths = (
  paths: string[],
  target: AgentSessionAttachmentUploadTarget,
  requestId?: string
): Promise<AgentSessionAttachmentPathUploadResult> =>
  window.api.fs.uploadPathsToAgentSessionAttachments({
    ...target,
    paths,
    ...(requestId ? { requestId } : {})
  })
export const abortNativeChatSessionAttachmentUpload = (requestId: string): void => {
  void window.api.fs.abortAgentSessionAttachmentUpload?.({ requestId }).catch(() => {})
}

/** The runtime status slice evicts replaced peers and accepts only current pairing snapshots. */
export function cachedNativeChatPasteUploadTarget(
  owner: NativeChatRuntimeSessionAttachmentOwner
): AgentSessionAttachmentUploadTarget | null {
  const entry = readRuntimeHostStatusEntry(owner.environmentId)
  const status = isRuntimeHostContactRevoked(entry) ? null : lastVerifiedRuntimeStatus(entry)
  if (!status?.capabilities?.includes(AGENT_SESSION_ATTACHMENTS_RUNTIME_CAPABILITY)) {
    return null
  }
  return uploadTargetFromStatus(owner, status)
}

/** A WSL host shown as idle: its next server has a new runtime id, so a cached target is refused. */
export function nativeChatPasteHostAsleep(environmentId: string): boolean {
  if (relayedWslHostOf(toRuntimeExecutionHostId(environmentId))?.idle) {
    return true
  }
  const { runtimeEnvironments, wslHostStatuses } = useAppStore.getState()
  const environment = runtimeEnvironmentById(runtimeEnvironments, environmentId)
  return (
    environment !== undefined &&
    isWslHostRuntimeEnvironment(environment) &&
    wslHostStatuses[environmentId]?.state === 'idle'
  )
}
