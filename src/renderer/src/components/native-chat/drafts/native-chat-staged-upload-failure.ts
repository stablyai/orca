// Failed staged-upload states. The host-aware half loads lazily: it reads the store, which statically imports the staged uploads.
import type {
  AgentSessionAttachmentPathUploadResult,
  AgentSessionAttachmentRefusalKind
} from '../../../../../shared/agent-session/agent-session-attachments'
import { formatNativeChatFileReference } from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import { nativeChatTextAttachmentParts } from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type * as HostWait from './native-chat-staged-upload-host-wait'
import type { NativeChatRuntimeSessionAttachmentOwner } from '../attachments/uploads/native-chat-attachment-owner'
import type { NativeChatStagedUploadState } from './native-chat-staged-uploads'
import type { StructuredAgentSessionUploadFailureReason } from '../session/structured/delivery/structured-agent-session-pending-sends'

type Owner = NativeChatRuntimeSessionAttachmentOwner
export type StagedUploadRefusal = {
  retryable: false
  kind?: AgentSessionAttachmentRefusalKind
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
  refusalKind?: AgentSessionAttachmentRefusalKind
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
const sameTarget = (
  st: NativeChatStagedUploadState | undefined,
  scope: string,
  o: Owner
): st is FailedStagedUploadState =>
  st?.status === 'failed' &&
  st.scope === scope &&
  st.owner.environmentId === o.environmentId &&
  st.owner.pairingRevision === o.pairingRevision &&
  st.owner.sessionId === o.sessionId

export const loadNativeChatStagedUploadHostWait = async () => {
  hostWait ??= await import('./native-chat-staged-upload-host-wait').catch(() => null)
}
export const hostAnsweredUploadError = (msg: string, r?: Omit<StagedUploadRefusal, 'retryable'>) =>
  tag(refusals, msg, { retryable: false, ...r })
export const unreachableUploadError = (msg: string, envId: string) =>
  tag(unreachableHosts, msg, envId)
export const readStagedUploadRefusal = (c: unknown) => read(refusals, c)
export const readStagedUploadUnreachableHost = (c: unknown) => read(unreachableHosts, c)
export const sanitizeUploadIpcError = (err: unknown) =>
  new Error(extractIpcErrorMessage(err, 'Upload failed.'))

export function uploadFailureReasonFromError(
  err: unknown
): StructuredAgentSessionUploadFailureReason | undefined {
  const reason = err instanceof Error ? err.message : String(err ?? '')
  const r = read(refusals, err)
  const env = r ? undefined : read(unreachableHosts, err)
  return r
    ? { ...r, reason }
    : env
      ? { reason, retryable: true, unreachable: true, environmentId: env }
      : undefined
}

export function failedState(
  reason: string,
  scope: string,
  owner: Owner,
  cause?: unknown
): NativeChatStagedUploadState {
  const r = read(refusals, cause)
  if (r) {
    return {
      status: 'failed',
      reason,
      scope,
      owner,
      retryable: false,
      ...(r.kind ? { refusalKind: r.kind } : {}),
      ...(r.byteLength !== undefined ? { byteLength: r.byteLength } : {})
    }
  }
  return hostWait
    ? hostWait.failedNativeChatStagedUpload(reason, scope, owner)
    : { status: 'failed', reason, scope, owner }
}

export function syncHostWatches(
  prev: NativeChatStagedUploadState | undefined,
  next: NativeChatStagedUploadState | undefined,
  ...args: Parameters<typeof HostWait.syncNativeChatStagedUploadHostWatches>
): void {
  if ([prev, next].some((st) => st?.status === 'failed' && st.unreachable)) {
    hostWait?.syncNativeChatStagedUploadHostWatches(...args)
  }
}

export function findPermanentBlocker(
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  scope: string,
  owner: Owner,
  paths: readonly string[]
): Error | undefined {
  const p = paths.find((x) => {
    const st = states.get(x)
    return sameTarget(st, scope, owner) && st.retryable === false
  })
  const st = p ? states.get(p) : undefined
  return p && st?.status === 'failed'
    ? hostAnsweredUploadError(st.reason, {
        kind: st.refusalKind,
        byteLength: st.byteLength,
        sourcePath: p,
        environmentId: owner.environmentId,
        fileCount: paths.length
      })
    : undefined
}

export function uploadResultFailureError(
  res: AgentSessionAttachmentPathUploadResult,
  source: string,
  environmentId: string
): Error {
  const sk = res.skipped.find((f) => f.sourcePath === source)
  if (sk) {
    return hostAnsweredUploadError(describeDropSkipReason(sk.reason) ?? sk.reason, {
      kind: sk.reason,
      sourcePath: source,
      environmentId
    })
  }
  const f = res.failed.find((x) => x.sourcePath === source)
  return f?.retryable === false
    ? hostAnsweredUploadError(f.reason, {
        kind: f.refusalKind,
        byteLength: f.byteLength,
        sourcePath: source,
        environmentId
      })
    : new Error(f?.reason ? extractIpcErrorMessage(f.reason, 'Upload failed.') : 'Upload failed.')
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
