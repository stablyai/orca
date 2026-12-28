// Failed staged-upload states. The host-aware half loads lazily: it reads the store, which statically imports the staged uploads.
import type * as HostWait from './native-chat-staged-upload-host-wait'
import type { NativeChatRuntimeSessionAttachmentOwner } from '@/store/native-chat/attachments/native-chat-attachment-owner'
import type { NativeChatStagedUploadState } from './native-chat-staged-uploads'
import {
  CODEX_AUDIO_FILE,
  type AgentSessionAttachmentPathUploadResult as PathResult
} from '#shared/agent-session/agent-session-attachments'
import {
  formatNativeChatFileReference,
  quoteNativeChatFileReference
} from '../../../../../shared/native-chat/input/composer/agent-image-paste'
import {
  nativeChatTextAttachmentParts,
  type ChatAttachmentSpan
} from '../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { StructuredAgentSessionUploadFailureReason as FailureReason } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
type Owner = NativeChatRuntimeSessionAttachmentOwner
export type StagedUploadRefusal = { retryable: false; kind?: string }
export type FailedStagedUploadState = {
  status: 'failed'
  reason: string
  scope: string
  owner: Owner
  unreachable?: true
  retryable?: false
  refusalKind?: string
}
let hostWait: typeof HostWait | null = null
const refusals = new WeakMap<object, StagedUploadRefusal>()
const unreachableHosts = new WeakMap<object, string>()
const tag = <T>(m: WeakMap<object, T>, msg: string, v: T) => {
  const err = new Error(msg)
  return (m.set(err, v), err)
}
const read = <T>(m: WeakMap<object, T>, c: unknown) =>
  typeof c === 'object' && c ? m.get(c) : undefined
export async function loadNativeChatStagedUploadHostWait(): Promise<void> {
  hostWait ??= await import('./native-chat-staged-upload-host-wait').catch(() => null)
}
export const hostAnsweredUploadError = (msg: string, r?: Omit<StagedUploadRefusal, 'retryable'>) =>
  tag(refusals, msg, { retryable: false, ...r })
export const unreachableUploadError = (msg: string, envId: string) =>
  tag(unreachableHosts, msg, envId)
export const readStagedUploadRefusal = (c: unknown) => read(refusals, c)
export const sanitizeUploadIpcError = (err: unknown) =>
  new Error(extractIpcErrorMessage(err, 'Upload failed.'))
export function uploadFailureReasonFromError(err: unknown): FailureReason | undefined {
  const env = read(unreachableHosts, err)
  return env ? { unreachable: true, environmentId: env } : undefined
}
export function failedState(
  reason: string,
  scope: string,
  owner: Owner,
  cause?: unknown
): NativeChatStagedUploadState {
  const r = read(refusals, cause)
  const base = { status: 'failed' as const, reason, scope, owner }
  return r
    ? { ...base, retryable: false, refusalKind: r.kind }
    : (hostWait?.failedNativeChatStagedUpload(reason, scope, owner) ?? base)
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
export const failedForTarget = (
  st: NativeChatStagedUploadState | undefined,
  s: string,
  o: Owner
): st is FailedStagedUploadState =>
  st?.status === 'failed' &&
  st.scope === s &&
  st.owner.environmentId === o.environmentId &&
  st.owner.pairingRevision === o.pairingRevision &&
  st.owner.sessionId === o.sessionId
export function uploadResultFailureError(res: PathResult, sourcePath: string): Error {
  const sk = res.skipped.find((f) => f.sourcePath === sourcePath)
  if (sk) {
    return hostAnsweredUploadError(describeDropSkipReason(sk.reason) ?? sk.reason, {
      kind: sk.reason
    })
  }
  const f = res.failed.find((x) => x.sourcePath === sourcePath)
  return sanitizeUploadIpcError(new Error(f?.reason || 'Upload failed.'))
}
export const oldHostUploadError = (notice: string) =>
  hostAnsweredUploadError(notice, { kind: 'old-host' })
export type PreparedStagedInput<T> = T & {
  audioRefs?: readonly ChatAttachmentSpan[]
  pickedAudio?: readonly ChatAttachmentSpan[]
}
export function rewriteUploadedStagedInput<
  T extends {
    text: string
    audioRefs?: readonly ChatAttachmentSpan[]
    attachments?: readonly { path: string; connectionId?: string | null }[]
  }
>(
  input: T,
  // A null destination formats a local file in place, preserving its selection on hand-back.
  uploaded: ReadonlyMap<string, string | null>,
  pickedAudio?: readonly ChatAttachmentSpan[],
  codexAudio = false
): PreparedStagedInput<T> {
  const remaining: ChatAttachmentSpan[] = []
  const audioRefs: ChatAttachmentSpan[] = []
  const restored = new Map(input.audioRefs?.map((span) => [span.start, span.path]))
  const picked = new Map(pickedAudio?.map((span) => [span.start, span.path]))
  let offset = 0
  let text = ''
  const parts = nativeChatTextAttachmentParts(
    input.text,
    true,
    (path) =>
      uploaded.has(path) || Boolean((restored.size || picked.size) && CODEX_AUDIO_FILE.test(path))
  )
  for (const [index, part] of parts.entries()) {
    const { path } = part
    const start = text.length
    const retained = path && restored.get(offset) === path
    const selected = path && picked.get(offset) === path
    const remote =
      path && (!pickedAudio || !CODEX_AUDIO_FILE.test(path) || selected)
        ? uploaded.get(path)
        : undefined
    const format = /^\S/.test(parts[index + 1]?.text ?? '')
      ? quoteNativeChatFileReference
      : formatNativeChatFileReference
    const token = path && remote !== undefined ? format(remote ?? path) : part.text
    text += token
    offset += part.text.length
    if (path && (retained || (codexAudio && remote && CODEX_AUDIO_FILE.test(remote)))) {
      audioRefs.push({ path: remote ?? path, token, start, end: text.length })
    } else if (selected && !remote) {
      remaining.push({ path, token, start, end: text.length })
    }
  }
  return {
    ...input,
    text,
    pickedAudio: remaining.length ? remaining : undefined,
    ...(audioRefs.length || input.audioRefs ? { audioRefs } : {}),
    attachments: input.attachments?.map((i) => ({ ...i, path: uploaded.get(i.path) ?? i.path }))
  }
}
export function enrichPrepareFailure(
  err: unknown,
  states: ReadonlyMap<string, NativeChatStagedUploadState>,
  scope: string,
  owner: Owner,
  paths: readonly string[]
): unknown {
  if (read(refusals, err) || read(unreachableHosts, err)) {
    return err
  }
  const st = paths
    .map((p) => states.get(p))
    .find((s) => failedForTarget(s, scope, owner) && Boolean(s.unreachable))
  return st?.status === 'failed' ? unreachableUploadError(st.reason, owner.environmentId) : err
}
