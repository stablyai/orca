import { randomUUID } from 'node:crypto'
import { fingerprintOrchestrationPeer } from '../orchestration/federation/environment-transport'
import { relayedLaneOpen } from './relayed-binary-lanes'
import { GITHUB_EXACT_OPERATION_UNSUPPORTED } from '../../../shared/github/work-items/work-item-target'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { RuntimeRpcEnvelopeSchema } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  enforceRelayedUpdaterFrame,
  type MobileDesktopRelayHost,
  type MobileDesktopRelayHosts
} from './mobile-desktop-relay-hosts'
import { failure, relayedClientAudience, type RelayLink } from './mobile-desktop-relay-link'
import { verifyRelayedAntigravityGeneration } from './relay-antigravity-generation'
import type { PendingRelayedGeneration } from './relay-generation-cancellation'
import { verifyRelayedGitHubAuthority } from './relay-github-authority'
import { createRelayedBrowserTab } from './relayed-browser-tab-create'
import { relayedSourceControlGenerationOperation } from './relayed-phone-frames'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'

/** Returns the frame to forward, or null when preflight handled or cancelled the request. */
export async function runRelayedRequestPreflight(args: {
  hosts: MobileDesktopRelayHosts
  prepareBrowserHost?: (host: MobileDesktopRelayHost) => Promise<string | null>
  link: RelayLink
  request: {
    id: string
    method: string
    params?: unknown
    binaryChannel?: unknown
    expectedPeerFingerprint?: unknown
    skipBrowserHost?: unknown
  }
  /** Its client tagged the request a poll (idlePassive). */
  background?: boolean
  outgoing: string
  socket: RemoteRuntimePassthroughSocket
  host: MobileDesktopRelayHost
  pendingGeneration: PendingRelayedGeneration | null
  isCurrent: () => boolean
  timeoutMs: number
}): Promise<string | null> {
  const { link, request, socket, host, pendingGeneration, isCurrent, timeoutMs } = args
  const isActive = () => isCurrent() && !pendingGeneration?.canceled
  function refuse(
    code: 'runtime_source_mismatch' | 'remote_runtime_unavailable',
    message: string
  ): null {
    if (isActive()) {
      const reply = link.replies.text(
        failure(
          request.id,
          code,
          message,
          undefined,
          isReplayOnlyFolderWorkspaceCreate(request)
            ? { reason: 'replay_only_capability_unconfirmed' }
            : undefined
        )
      )
      if (reply) {
        link.phone.reply(reply.frame, reply.method)
      }
    }
    return null
  }
  let outgoing = args.outgoing
  try {
    // Its channel closed while the link opened: the queued request is cancelled, never sent.
    if (!isActive()) {
      return null
    }
    if (
      request.expectedPeerFingerprint !== undefined &&
      (typeof request.expectedPeerFingerprint !== 'string' ||
        request.expectedPeerFingerprint !== fingerprintOrchestrationPeer(host.pairing.publicKeyB64))
    ) {
      return refuse('runtime_source_mismatch', 'The paired server identity changed.')
    }
    if (!relayedLaneOpen(link, request)) {
      link.replies.cancel(request.id)
      return null
    }
    // A poll's status read (tagged background) starts no browser-host lease: each start restarts
    // the lease's two-minute release after its last page, so polls alone would keep it held with
    // no one using it. On a WSL host the lease is idle-passive and never holds it awake.
    if (request.method === 'status.get' && !args.background && request.skipBrowserHost !== true) {
      await args.prepareBrowserHost?.(host)
    }
    if (isReplayOnlyFolderWorkspaceCreate(request)) {
      await verifyFolderWorkspaceReplayCapability(host, link, socket, timeoutMs)
    }
    if (request.method === 'status.get' || request.method.startsWith('updater.')) {
      const gated = await enforceRelayedUpdaterFrame(
        args.hosts,
        host,
        request,
        outgoing,
        link,
        link.phone,
        isActive
      )
      if (gated === null || !isActive()) {
        return null
      }
      outgoing = gated
    }
    if (
      request.method === 'browser.tabCreate' &&
      (await createRelayedBrowserTab({
        hosts: args.hosts,
        prepareBrowserHost: args.prepareBrowserHost,
        link,
        frame: outgoing,
        socket,
        isCurrent,
        timeoutMs
      }))
    ) {
      return null
    }
    const verifyArgs = {
      method: request.method,
      frame: outgoing,
      socket,
      replies: link.replies,
      isCurrent,
      timeoutMs
    }
    const verification =
      verifyRelayedGitHubAuthority(verifyArgs) ??
      verifyRelayedAntigravityGeneration({
        ...verifyArgs,
        hosts: args.hosts,
        host,
        audience: relayedClientAudience(link.phone),
        capabilityCache: link.antigravityCapabilities,
        signal: pendingGeneration?.abortController.signal,
        connectionSignal: link.abortController.signal
      })
    if (verification) {
      await verification
    }
    return isActive() ? outgoing : null
  } catch (error) {
    const unavailable =
      request.method === 'browser.tabCreate' ||
      request.method === 'status.get' ||
      (isReplayOnlyFolderWorkspaceCreate(request) &&
        error instanceof RemoteRuntimeClientError &&
        (error.code === 'remote_runtime_unavailable' || error.code === 'runtime_timeout')) ||
      relayedSourceControlGenerationOperation(request.method) !== undefined ||
      (error instanceof Error && error.message === GITHUB_EXACT_OPERATION_UNSUPPORTED)
    return refuse(
      unavailable ? 'remote_runtime_unavailable' : 'runtime_source_mismatch',
      error instanceof Error ? error.message : 'Unable to confirm the executing Orca server.'
    )
  }
}

function isReplayOnlyFolderWorkspaceCreate(request: { method: string; params?: unknown }): boolean {
  return (
    request.method === 'folderWorkspace.create' &&
    typeof request.params === 'object' &&
    request.params !== null &&
    !Array.isArray(request.params) &&
    'clientMutationReplayOnly' in request.params &&
    request.params.clientMutationReplayOnly === true
  )
}

async function verifyFolderWorkspaceReplayCapability(
  host: MobileDesktopRelayHost,
  link: RelayLink,
  socket: RemoteRuntimePassthroughSocket,
  timeoutMs: number
): Promise<void> {
  if (host.pairingRevision === undefined) {
    throw new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'The WSL host identity could not be confirmed for a replay-only workspace retry.'
    )
  }
  const id = `relay-replay-capability:${randomUUID()}`
  const status = RuntimeRpcEnvelopeSchema.parse(
    await link.replies.request(
      id,
      () => socket.send(JSON.stringify({ id, method: 'status.get' })),
      timeoutMs,
      link.abortController.signal
    )
  )
  if (
    !('ok' in status) ||
    !status.ok ||
    typeof status._meta?.runtimeId !== 'string' ||
    !status._meta.runtimeId ||
    (host.runtimeId !== null &&
      host.runtimeId !== undefined &&
      status._meta.runtimeId !== host.runtimeId)
  ) {
    throw new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'The WSL host identity could not be confirmed for a replay-only workspace retry.'
    )
  }
  const result = status.result
  const capabilities =
    typeof result === 'object' &&
    result !== null &&
    !Array.isArray(result) &&
    'capabilities' in result &&
    Array.isArray(result.capabilities)
      ? result.capabilities
      : []
  if (!capabilities.includes(FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY)) {
    throw new RemoteRuntimeClientError(
      'remote_runtime_unavailable',
      'The WSL host does not support replay-only folder workspace retries; nothing was sent.'
    )
  }
}
