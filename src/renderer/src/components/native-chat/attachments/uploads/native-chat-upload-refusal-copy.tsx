import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react'
import { RotateCw } from 'lucide-react'
import * as Att from '../../../../../../shared/agent-session/agent-session-attachments'
import { nativeChatTextAttachmentParts } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { nativeChatFileType } from '../../files/NativeChatFileCard'
import * as Drafts from '../../drafts/native-chat-composer-draft-store'
import * as ComposerInput from '../../composer/editor/native-chat-composer-input'
import { isNativeChatStagedUploadPath } from '../../drafts/native-chat-draft-attachment-staging'
import * as Staged from '../../drafts/native-chat-staged-uploads'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import type { NativeChatComposerImageAttachment } from '../chips/native-chat-image-attachment'
import type { StructuredAgentSessionUploadFailureReason } from '../../session/structured/delivery/structured-agent-session-pending-sends'
type Failed = Extract<Staged.NativeChatStagedUploadState, { status: 'failed' }>
type Parts = [string, string | null, string, string]
type UploadCtx = { hostOffline: boolean; scope?: string }
type UploadNotice = NativeChatComposerNotice & { removePaths?: readonly string[] }
export const NativeChatComposerHostOfflineContext = createContext<UploadCtx | null>(null)
const LIMIT = Att.formatByteCeiling(Att.AGENT_SESSION_ATTACHMENT_MAX_BYTES)
export const defaultUploadHostLabel = (id: string) =>
  selectExecutionHostDisplayLabel(useAppStore.getState(), toRuntimeExecutionHostId(id))
export const scopedUploadState = (
  st: Staged.NativeChatStagedUploadState | undefined,
  m?: { scope?: string; envId?: string | null }
) =>
  st?.status === 'failed' &&
  ((m?.scope && st.scope !== m.scope) ||
    (m?.envId !== undefined && st.owner.environmentId !== m.envId))
    ? undefined
    : st
export function useComposerUploadState(path: string | undefined) {
  const ctx = useContext(NativeChatComposerHostOfflineContext)
  const state = scopedUploadState(Staged.useNativeChatStagedUploadState(path), ctx ?? undefined)
  const failedState =
    state?.status === 'failed' && !(state.unreachable && ctx?.hostOffline) ? state : undefined
  const progress = Staged.uploadProgressPercent(state)
  return { ctx, state, progress, failed: Boolean(failedState), failedState }
}
export function nativeChatUploadCardMeta(
  path: string,
  state?: Staged.NativeChatStagedUploadState,
  t: Translate = translate
): string {
  const type = nativeChatFileType(path)
  if (state?.status === 'uploading') {
    const lbl = t('components.native-chat.composer.uploadingLabel', 'Uploading')
    return `${lbl} ${Staged.uploadProgressPercent(state) ?? 0}%`
  }
  if (state?.status !== 'failed' || state.retryable !== false) {
    return type
  }
  const k = state.refusalKind
  if (k === 'over-limit' && state.byteLength !== undefined) {
    return `${type} · ${Att.formatByteCeiling(state.byteLength)}`
  }
  const tag = k === 'missing' ? 'Not found' : k === 'permission-denied' ? 'No access' : 'Not sent'
  return `${type} · ${tag}`
}
function refusalParts(
  k: Failed['refusalKind'],
  f: string | null,
  reason: string,
  bytes: number | undefined,
  host: string,
  deliv: boolean
): Parts {
  const ed = deliv ? 'Edit to remove' : 'Remove'
  const again = deliv ? 'then edit to attach it again.' : 'then attach it again.'
  if (k === 'over-limit' && bytes !== undefined && f) {
    const tail = ` is ${Att.formatByteCeiling(bytes)}, over the ${LIMIT} limit.`
    return ['', f, tail, `${ed} it or attach a smaller copy.`]
  }
  if (k === 'missing' && f) {
    return ['', f, ' is no longer at its original path.', `${ed} it or attach it again.`]
  }
  if (k === 'permission-denied' && f) {
    return ["Orca can't read ", f, '.', `Allow Orca to read it, ${again}`]
  }
  if (k === 'old-host') {
    const lead = `${host} needs a newer Orca to receive`
    return f
      ? [`${lead} `, f, '.', `Update Orca there, ${again}`]
      : [`${lead} files.`, null, '', `Update Orca there, ${again}`]
  }
  const next = deliv ? '' : 'Remove it or attach another file.'
  return f ? ['', f, `: ${reason}`, next] : [reason, null, '', '']
}
export function nativeChatUploadDeliveryNoticeText(
  f: StructuredAgentSessionUploadFailureReason,
  t: Translate = translate,
  hostLabel = defaultUploadHostLabel
): string {
  if (f === 'stalled') {
    return t(
      'components.native-chat.composer.uploadStalled',
      'Upload stalled — check your connection and retry'
    )
  }
  if (f.retryable) {
    return f.unreachable && f.environmentId
      ? `Not sent: can't reach ${hostLabel(f.environmentId)}.`
      : t('components.native-chat.composer.uploadFailed', 'Upload failed')
  }
  const many = f.kind === 'old-host' && (f.fileCount ?? 0) > 1
  const file = many || !f.sourcePath ? null : basename(f.sourcePath)
  const host = f.environmentId ? hostLabel(f.environmentId) : 'The host'
  const [b, bold, a, n] = refusalParts(f.kind, file, f.reason, f.byteLength, host, true)
  return `Not sent: ${b}${bold ?? ''}${a}${n ? ` ${n}` : ''}`
}
const notice = (
  key: string,
  [b, bold, a, n]: Parts,
  action: NativeChatComposerNotice['action'],
  removePaths?: readonly string[]
): UploadNotice => ({
  key,
  kind: 'error',
  text: `${b}${bold ?? ''}${a} ${n}`,
  content: (
    <>
      {b}
      {bold && <strong className="font-semibold">{bold}</strong>}
      {a} <span className="text-muted-foreground">{n}</span>
    </>
  ),
  action,
  ...(removePaths && { removePaths })
})
export function buildComposerUploadNotices(args: {
  entries: readonly { path: string; state: Failed }[]
  hostOfflineRowShown: boolean
  onRemovePaths?: (paths: readonly string[]) => void
  onRetryPath?: (path: string) => void
  hostLabel?: (id: string) => string
  t?: Translate
}): UploadNotice[] {
  const t = args.t ?? translate
  const hostLabel = args.hostLabel ?? defaultUploadHostLabel
  const onRetry = args.onRetryPath ?? Staged.retryNativeChatStagedUpload
  const notices: UploadNotice[] = []
  const oldHosts = new Map<string, string[]>()
  const rm = (p: readonly string[]) => ({
    label: t('components.native-chat.notes.remove', 'Remove'),
    onClick: () => args.onRemovePaths?.(p)
  })
  const retryIcon = <RotateCw className="size-3" aria-hidden />
  const retryTitle = t('components.native-chat.composer.retryUpload', 'Retry upload')
  for (const { path, state } of args.entries) {
    if (state.unreachable && args.hostOfflineRowShown) {
      continue
    }
    const envId = state.owner.environmentId
    if (state.retryable === false && state.refusalKind === 'old-host') {
      oldHosts.set(envId, [...(oldHosts.get(envId) ?? []), path])
      continue
    }
    const [host, refusal, name] = [hostLabel(envId), state.retryable === false, basename(path)]
    const next = state.unreachable ? `Can't reach ${host}.` : state.reason
    const parts: Parts = refusal
      ? refusalParts(state.refusalKind, name, state.reason, state.byteLength, host, false)
      : ['', name, " didn't finish uploading.", next]
    const retry = {
      label: t('common.retry', 'Retry'),
      title: retryTitle,
      icon: retryIcon,
      onClick: () => onRetry(path)
    }
    const key = `${refusal ? 'upload-refusal' : 'upload-retry'}:${path}`
    notices.push(notice(key, parts, refusal ? rm([path]) : retry, refusal ? [path] : undefined))
  }
  for (const [envId, paths] of oldHosts) {
    const file = paths.length === 1 ? basename(paths[0]!) : null
    const parts = refusalParts('old-host', file, '', undefined, hostLabel(envId), false)
    notices.push(notice(`upload-old-host:${envId}:${file ?? 'many'}`, parts, rm(paths), paths))
  }
  return notices
}
const failedSnapshots = new WeakMap<readonly string[], { path: string; state: Failed }[]>()
const EMPTY_FAILED: { path: string; state: Failed }[] = []
function readFailed(paths: readonly string[], scope: string, envId?: string | null, sid?: string) {
  const next = paths.flatMap((path) => {
    const st = Staged.getNativeChatStagedUploadState(path)
    const match =
      st?.status === 'failed' &&
      st.scope === scope &&
      (!envId || st.owner.environmentId === envId) &&
      (!sid || st.owner.sessionId === sid)
    return match ? [{ path, state: st }] : []
  })
  const cur = failedSnapshots.get(paths)
  const same =
    cur?.length === next.length &&
    cur.every((e, i) => e.path === next[i]?.path && e.state === next[i]?.state)
  return same ? cur : (failedSnapshots.set(paths, next), next)
}
function removeTextRefs(
  scopeKey: string,
  input: ComposerInput.NativeChatComposerInput | null,
  targets: Set<string>
): void {
  const text = input?.value ?? Drafts.readNativeChatComposerDraft(scopeKey).text
  const changes: { from: number; to: number; text: string }[] = []
  let off = 0
  for (const p of nativeChatTextAttachmentParts(text, true, (x) => targets.has(x))) {
    if (p.path !== undefined) {
      const [from, to] = [off, off + p.text.length]
      const trail = text[to] === ' ' ? 1 : 0
      const lead = !trail && text[from - 1] === ' ' && (changes.at(-1)?.to ?? 0) < from ? 1 : 0
      changes.push({ from: from - lead, to: to + trail, text: '' })
    }
    off += p.text.length
  }
  const len = text.length - changes.reduce((n, ch) => n + (ch.to - ch.from), 0)
  const caret = Math.min(input?.selectionStart ?? len, len)
  const edit = { changes, selection: { start: caret, end: caret } }
  if (!changes.length || input?.applyTextEdit?.(edit)) {
    return
  }
  const next = changes.reduceRight((s, ch) => s.slice(0, ch.from) + s.slice(ch.to), text)
  Drafts.updateNativeChatComposerDraft(scopeKey, { text: next, document: undefined }, 'immediate')
  void (input && ComposerInput.writeNativeChatComposerText(input, next, caret))
}
export function useUploadNotices(
  scopeKey: string,
  draft: string,
  attachments: {
    imageAttachments: readonly NativeChatComposerImageAttachment[]
    removeImageAttachment: (id: string) => void
  },
  mentions: { notices: readonly NativeChatComposerNotice[] },
  textareaRef: { current: ComposerInput.NativeChatComposerInput | null },
  session?: { sessionId?: string; runtimeEnvironmentId?: string | null }
) {
  const t = useTranslate()
  const { imageAttachments, removeImageAttachment } = attachments
  const hostOffline = mentions.notices.some((n) => n.key === 'host-outage')
  const onRemove = useCallback(
    (targetPaths: readonly string[]) => {
      const targets = new Set(targetPaths)
      imageAttachments.forEach((i) => i.path && targets.has(i.path) && removeImageAttachment(i.id))
      removeTextRefs(scopeKey, textareaRef.current, targets)
    },
    [scopeKey, imageAttachments, removeImageAttachment, textareaRef]
  )
  const pathsKey = useMemo(() => {
    const imgs = imageAttachments.flatMap((i) => (i.path && !i.unavailableName ? [i.path] : []))
    const txt = nativeChatTextAttachmentParts(draft, true, isNativeChatStagedUploadPath)
    return [...new Set([...imgs, ...txt.flatMap((p) => (p.path ? [p.path] : []))])].join('\0')
  }, [draft, imageAttachments])
  const paths = useMemo(() => (pathsKey ? pathsKey.split('\0') : []), [pathsKey])
  const sub = useCallback(
    (l: () => void) => (paths.length ? Staged.subscribeStagedUploadPaths(paths, l) : () => {}),
    [paths]
  )
  const [envId, sid] = [session?.runtimeEnvironmentId, session?.sessionId]
  const snap = useCallback(
    () => readFailed(paths, scopeKey, envId, sid),
    [paths, scopeKey, envId, sid]
  )
  const failed = useSyncExternalStore(sub, snap, () => EMPTY_FAILED)
  const uploadNotices = useMemo<NativeChatComposerNotice[]>(
    () =>
      buildComposerUploadNotices({ entries: failed, hostOfflineRowShown: hostOffline, t }).map(
        ({ removePaths, ...n }) =>
          removePaths && n.action
            ? { ...n, action: { ...n.action, onClick: () => onRemove(removePaths) } }
            : n
      ),
    [failed, hostOffline, onRemove, t]
  )
  const uploadCtx = useMemo(() => ({ hostOffline, scope: scopeKey }), [hostOffline, scopeKey])
  const notices = uploadNotices.length ? [...mentions.notices, ...uploadNotices] : mentions.notices
  const hasPermanentRefusal = failed.some((e) => e.state.retryable === false)
  return { notices, uploadCtx, hasPermanentRefusal }
}
