import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getNativeChatStagedUploadState,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState
} from './native-chat-staged-uploads'

type StartStagedUploads = (
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
) => Promise<void>

/**
 * Retry resolves the owner again at execution time: a tunnel reconnect can rotate the pairing
 * revision (and with it the endpoint main dials) while the failed chip keeps the identity it
 * captured. The session and environment never change — where the scope still resolves to a live
 * chat, that chat must still be the captured session — and only a revision proven to continue
 * the same host may replace the captured one, so an unproven rotation keeps the failed state.
 * Returns whether a retry was dispatched.
 */
export async function retryStagedUploadWithCurrentOwner(
  scope: string,
  captured: NativeChatRuntimeSessionAttachmentOwner,
  path: string,
  start: StartStagedUploads
): Promise<boolean> {
  // A chunk that fails to load must not strand the chip silently differently from a refusal:
  // the failed state stays, and the next Retry click tries the load again.
  const [ownerModule, revisionModule] = await Promise.all([
    import('../attachments/uploads/native-chat-attachment-owner'),
    import('@/runtime/rpc/environment-revisions/runtime-environment-revision')
  ]).catch(() => [] as const)
  if (!ownerModule || !revisionModule) {
    return false
  }
  const { resolveNativeChatRuntimeSessionAttachmentOwner } = ownerModule
  const { resolveContinuedRuntimeEnvironmentRevision } = revisionModule
  const live = ownerModule.resolveNativeChatStructuredDraftAttachmentOwner?.(scope)
  if (
    live !== undefined &&
    (live.kind !== 'runtime-session' ||
      live.sessionId !== captured.sessionId ||
      live.environmentId !== captured.environmentId)
  ) {
    return false
  }
  const current = resolveNativeChatRuntimeSessionAttachmentOwner({
    sessionId: captured.sessionId,
    runtimeEnvironmentId: captured.environmentId
  })
  if (current.kind !== 'runtime-session') {
    return false
  }
  // A relayed WSL host's revision is its paired machine's, so continuity is keyed there.
  if (
    resolveContinuedRuntimeEnvironmentRevision(
      pairingEnvironmentId(captured.environmentId),
      captured.pairingRevision
    ) !== current.pairingRevision
  ) {
    return false
  }
  await start(scope, current, [path])
  return true
}

export function registerStagedUploadRetry(start: StartStagedUploads): void {
  setNativeChatStagedUploadRetryHandler((s, o, p) => {
    const rearmAfterRefusal = (): void => {
      // The host-regain watch consumes one failed-state object per regain; a refused retry
      // leaves it untouched, so swap in a fresh copy to let the next regain try again.
      const st = getNativeChatStagedUploadState(p)
      if (st?.status === 'failed' && st.unreachable) {
        setNativeChatStagedUploadState(p, { ...st })
      }
    }
    void retryStagedUploadWithCurrentOwner(s, o, p, start).then(
      (dispatched) => void (!dispatched && rearmAfterRefusal()),
      rearmAfterRefusal
    )
  })
}
