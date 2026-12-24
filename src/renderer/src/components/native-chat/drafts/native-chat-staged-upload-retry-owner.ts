import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getNativeChatStagedUploadState,
  retryNativeChatStagedUpload,
  setNativeChatStagedUploadRetryHandler,
  setNativeChatStagedUploadState
} from './native-chat-staged-uploads'
import { stagedUploadTransfer } from './native-chat-staged-upload-transfers'

type StartStagedUploads = (
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  paths: readonly string[]
) => Promise<void>

type RevisionReads = {
  getRuntimeEnvironmentRegistration: (
    environmentId: string
  ) => NativeChatRuntimeSessionAttachmentOwner['registration']
  getRuntimeEnvironmentRevision: (environmentId: string) => number | undefined
  isRuntimeEnvironmentRegistrationRetired: (
    registration: NativeChatRuntimeSessionAttachmentOwner['registration']
  ) => boolean
  isRuntimeEnvironmentRevisionRetired: (
    environmentId: string,
    revision: number | undefined
  ) => boolean
  resolveContinuedRuntimeEnvironmentRevision: (
    environmentId: string,
    revision: number | undefined
  ) => number | undefined
  runtimeEnvironmentContinuityStamp: (environmentId: string) => string
}

let revisionModule: RevisionReads | null = null

async function loadRevisionModule(): Promise<RevisionReads | null> {
  revisionModule ??=
    await import('@/runtime/rpc/environment-revisions/runtime-environment-revision').catch(
      () => null
    )
  return revisionModule
}

// A retired registration never continues, even if a replacement later proves a rotation from
// the same number; otherwise a captured owner follows only a chain from its own registration.
function capturedRegistrationMoved(
  m: RevisionReads,
  captured: NativeChatRuntimeSessionAttachmentOwner,
  pairingId: string,
  continued: number | undefined
): boolean {
  if (
    captured.registration !== undefined &&
    m.isRuntimeEnvironmentRegistrationRetired(captured.registration)
  ) {
    return true
  }
  if (continued !== captured.pairingRevision) {
    return false
  }
  return captured.registration === undefined
    ? m.isRuntimeEnvironmentRevisionRetired(pairingId, captured.pairingRevision)
    : captured.registration !== m.getRuntimeEnvironmentRegistration(pairingId)
}

export type StagedUploadRetryOutcome =
  | { dispatched: true; stampBefore: string }
  /** `stampBefore`: the continuity stamp at the gate, for level reconciliation. */
  | { dispatched: false; stampBefore?: string }

/**
 * Retry resolves the owner again at execution time: a tunnel reconnect can rotate the pairing
 * revision (and with it the endpoint main dials) while the failed chip keeps the identity it
 * captured. The session and environment never change — where the scope still resolves to a live
 * chat, that chat must still be the captured session — and only a revision proven to continue
 * the same host may replace the captured one, so an unproven rotation keeps the failed state.
 */
export async function retryStagedUploadWithCurrentOwner(
  scope: string,
  captured: NativeChatRuntimeSessionAttachmentOwner,
  path: string,
  start: StartStagedUploads
): Promise<StagedUploadRetryOutcome> {
  // A chunk that fails to load must not strand the chip silently differently from a refusal:
  // the failed state stays, and the next Retry click tries the load again.
  const [ownerModule, revision] = await Promise.all([
    import('../attachments/uploads/native-chat-attachment-owner'),
    loadRevisionModule()
  ]).catch(() => [] as const)
  if (!ownerModule || !revision) {
    return { dispatched: false }
  }
  const { resolveNativeChatRuntimeSessionAttachmentOwner } = ownerModule
  const live = ownerModule.resolveNativeChatStructuredDraftAttachmentOwner?.(scope)
  if (
    live !== undefined &&
    (live.kind !== 'runtime-session' ||
      live.sessionId !== captured.sessionId ||
      live.environmentId !== captured.environmentId)
  ) {
    return { dispatched: false }
  }
  const current = resolveNativeChatRuntimeSessionAttachmentOwner({
    sessionId: captured.sessionId,
    runtimeEnvironmentId: captured.environmentId
  })
  if (current.kind !== 'runtime-session') {
    return { dispatched: false }
  }
  // A relayed WSL host's revision is its paired machine's, so continuity is keyed there.
  const pairingId = pairingEnvironmentId(captured.environmentId)
  const stampBefore = revision.runtimeEnvironmentContinuityStamp(pairingId)
  const continued = revision.resolveContinuedRuntimeEnvironmentRevision(
    pairingId,
    captured.pairingRevision
  )
  if (
    continued !== current.pairingRevision ||
    capturedRegistrationMoved(revision, captured, pairingId, continued)
  ) {
    return { dispatched: false, stampBefore }
  }
  await start(scope, current, [path])
  return { dispatched: true, stampBefore }
}

export function registerStagedUploadRetry(start: StartStagedUploads): void {
  // One attempt per path: host-regain, continuity, manual and reconcile retries all funnel here,
  // and an attempt holds its path until the transfer records success or failure.
  const attemptsInFlight = new Set<string>()
  // A retry requested while an attempt runs is replayed once that attempt settles failed.
  const retryAfterSettle = new Set<string>()
  setNativeChatStagedUploadRetryHandler((s, o, p) => {
    if (attemptsInFlight.has(p)) {
      retryAfterSettle.add(p)
      return
    }
    attemptsInFlight.add(p)
    const settle = (): void => {
      attemptsInFlight.delete(p)
    }
    const rearmAfterRefusal = (): void => {
      // The host-regain watch consumes one failed-state object per regain; a refused retry
      // leaves it untouched, so swap in a fresh copy to let the next regain try again.
      const st = getNativeChatStagedUploadState(p)
      if (st?.status === 'failed' && st.unreachable) {
        setNativeChatStagedUploadState(p, { ...st })
      }
    }
    // Rearm recreates watches that baseline on the current stamp, so a publication that landed
    // mid-attempt would be lost. Reconcile at level: retry once only if the stamp moved and now
    // proves this host. Each pass needs a new publication, so attempts cannot loop.
    const reconcileMissedContinuity = (stampBefore?: string): boolean => {
      const m = revisionModule
      if (stampBefore === undefined || !m) {
        return false
      }
      const pairingId = pairingEnvironmentId(o.environmentId)
      if (m.runtimeEnvironmentContinuityStamp(pairingId) === stampBefore) {
        return false
      }
      const continued = m.resolveContinuedRuntimeEnvironmentRevision(pairingId, o.pairingRevision)
      if (
        continued !== m.getRuntimeEnvironmentRevision(pairingId) ||
        capturedRegistrationMoved(m, o, pairingId, continued)
      ) {
        return false
      }
      retryNativeChatStagedUpload(p)
      return true
    }
    const settlePendingRetry = (dispatched: boolean): void => {
      if (dispatched) {
        retryAfterSettle.delete(p)
      } else if (retryAfterSettle.delete(p)) {
        retryNativeChatStagedUpload(p)
      }
    }
    void retryStagedUploadWithCurrentOwner(s, o, p, start).then(
      (outcome) => {
        if (!outcome.dispatched) {
          settle()
          rearmAfterRefusal()
          let dispatched = false
          try {
            dispatched = reconcileMissedContinuity(outcome.stampBefore)
          } catch {
            // The rearmed failed state stays; a later publication or a Retry click tries again.
          }
          settlePendingRetry(dispatched)
          return
        }
        // The transfer records its own failure state; hold the path until that has happened.
        void stagedUploadTransfer(p).then(() => {
          settle()
          if (getNativeChatStagedUploadState(p)?.status !== 'failed') {
            retryAfterSettle.delete(p)
            return
          }
          let dispatched = false
          try {
            dispatched = reconcileMissedContinuity(outcome.stampBefore)
          } catch {
            // The failed state stays; a later publication or a Retry click tries again.
          }
          settlePendingRetry(dispatched)
        })
      },
      () => {
        settle()
        rearmAfterRefusal()
        settlePendingRetry(false)
      }
    )
  })
}
