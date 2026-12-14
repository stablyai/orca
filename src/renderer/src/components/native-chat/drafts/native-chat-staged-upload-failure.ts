// Failed staged-upload states. The host-aware half loads lazily: it reads the store, which statically imports the staged uploads.
import type * as HostWait from './native-chat-staged-upload-host-wait'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatStagedUploadState } from './native-chat-staged-uploads'
import type {
  AgentSessionAttachmentPathUploadResult as PathResult,
  AgentSessionAttachmentRefusalKind as RefusalKind
} from '../../../../../shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { StructuredAgentSessionUploadFailureReason as FailureReason } from '../session/structured/delivery/structured-agent-session-pending-sends'
type Owner = NativeChatRuntimeSessionAttachmentOwner
export type StagedUploadRefusal = {
  retryable: false
  kind?: RefusalKind
  byteLength?: number
  sourcePath?: string
  environmentId?: string
  fileCount?: number
}
export type FailedStagedUploadState = {
  status: 'failed'
  reason: string
  scope: string
  owner: Owner
  unreachable?: true
  retryable?: false
  refusalKind?: RefusalKind
  byteLength?: number
}
let hostWait: typeof HostWait | null = null
const refusals = new WeakMap<object, StagedUploadRefusal>()
const unreachableHosts = new WeakMap<object, string>()
const tag = <T>(m: WeakMap<object, T>, msg: string, v: T) => {
  const err = new Error(msg)
  m.set(err, v)
  return err
}
const read = <T>(m: WeakMap<object, T>, c: unknown) =>
  typeof c === 'object' && c ? m.get(c) : undefined
/** Loads the host-aware half; until it loads, failures stay plain (manual Retry only). */
export async function loadNativeChatStagedUploadHostWait(): Promise<void> {
  hostWait ??= await import('./native-chat-staged-upload-host-wait').catch(() => null)
}
/** A refusal the host itself gave (a skipped file, an old server), which no reconnect fixes. */
export const hostAnsweredUploadError = (
  message: string,
  refusal?: Omit<StagedUploadRefusal, 'retryable'>
): Error => tag(refusals, message, { retryable: false, ...refusal })
export const unreachableUploadError = (message: string, envId: string): Error =>
  tag(unreachableHosts, message, envId)
export const readStagedUploadRefusal = (c: unknown) => read(refusals, c)
export const readStagedUploadUnreachableHost = (c: unknown) => read(unreachableHosts, c)
export const sanitizeUploadIpcError = (err: unknown) =>
  new Error(extractIpcErrorMessage(err, 'Upload failed.'))
export function uploadFailureReasonFromError(err: unknown): FailureReason | undefined {
  const reason = err instanceof Error ? err.message : String(err ?? '')
  const r = read(refusals, err)
  if (r) {
    return { ...r, reason }
  }
  const env = read(unreachableHosts, err)
  return env ? { reason, retryable: true, unreachable: true, environmentId: env } : undefined
}
/** `cause`: the error behind it; only a host that never answered retries on reconnect. */
export function failedState(
  reason: string,
  scope: string,
  owner: NativeChatRuntimeSessionAttachmentOwner,
  cause?: unknown
): NativeChatStagedUploadState {
  const r = read(refusals, cause)
  if (r) {
    const extra = {
      ...(r.kind && { refusalKind: r.kind }),
      ...(r.byteLength !== undefined && { byteLength: r.byteLength })
    }
    return { status: 'failed', reason, scope, owner, retryable: false, ...extra }
  }
  return hostWait
    ? hostWait.failedNativeChatStagedUpload(reason, scope, owner)
    : { status: 'failed', reason, scope, owner }
}
/** Re-syncs the regain watches when a path enters or leaves waiting on its host. */
export function syncHostWatches(
  prev: NativeChatStagedUploadState | undefined,
  next: NativeChatStagedUploadState | undefined,
  ...args: Parameters<typeof HostWait.syncNativeChatStagedUploadHostWatches>
): void {
  if ([prev, next].some((st) => st?.status === 'failed' && st.unreachable)) {
    hostWait?.syncNativeChatStagedUploadHostWatches(...args)
  }
}
const sameTarget = (
  st: NativeChatStagedUploadState | undefined,
  s: string,
  o: Owner
): st is FailedStagedUploadState =>
  st?.status === 'failed' &&
  st.scope === s &&
  st.owner.environmentId === o.environmentId &&
  st.owner.pairingRevision === o.pairingRevision &&
  st.owner.sessionId === o.sessionId
export function findPermanentBlocker(
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  scope: string,
  owner: Owner,
  paths: readonly string[]
): Error | undefined {
  for (const p of paths) {
    const st = states.get(p)
    if (sameTarget(st, scope, owner) && st.retryable === false) {
      const r = { kind: st.refusalKind, byteLength: st.byteLength, sourcePath: p }
      return hostAnsweredUploadError(st.reason, {
        ...r,
        environmentId: owner.environmentId,
        fileCount: paths.length
      })
    }
  }
  return undefined
}
export function uploadResultFailureError(
  res: PathResult,
  sourcePath: string,
  environmentId: string
): Error {
  const sk = res.skipped.find((f) => f.sourcePath === sourcePath)
  if (sk) {
    const msg = describeDropSkipReason(sk.reason) ?? sk.reason
    return hostAnsweredUploadError(msg, { kind: sk.reason, sourcePath, environmentId })
  }
  const f = res.failed.find((x) => x.sourcePath === sourcePath)
  if (f?.retryable === false) {
    const { refusalKind: kind, byteLength, reason } = f
    return hostAnsweredUploadError(reason, { kind, byteLength, sourcePath, environmentId })
  }
  return new Error(
    f?.reason ? extractIpcErrorMessage(f.reason, 'Upload failed.') : 'Upload failed.'
  )
}
export const oldHostUploadError = (notice: string, owner: Owner, paths: readonly string[]) =>
  hostAnsweredUploadError(notice, {
    kind: 'old-host',
    sourcePath: paths[0],
    environmentId: owner.environmentId,
    fileCount: paths.length
  })
export const rewriteUploadedStagedInput = <
  T extends {
    text: string
    attachments?: readonly { path: string; connectionId?: string | null }[]
  }
>(
  input: T,
  uploaded: ReadonlyMap<string, string>
): T => ({
  ...input,
  text: nativeChatTextAttachmentParts(input.text, true, (p) => uploaded.has(p))
    .map((p) => (p.path ? formatNativeChatFileReference(uploaded.get(p.path)!) : p.text))
    .join(''),
  attachments: input.attachments?.map((i) => ({ ...i, path: uploaded.get(i.path) ?? i.path }))
})
export function enrichPrepareFailure(
  err: unknown,
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  scope: string,
  owner: Owner,
  paths: readonly string[]
): unknown {
  if (read(refusals, err)) {
    return err
  }
  const permanent = findPermanentBlocker(states, scope, owner, paths)
  if (permanent || read(unreachableHosts, err)) {
    return permanent ?? err
  }
  const st = paths
    .map((p) => states.get(p))
    .find(
      (s): s is FailedStagedUploadState => sameTarget(s, scope, owner) && Boolean(s.unreachable)
    )
  return st ? unreachableUploadError(st.reason, owner.environmentId) : err
}
