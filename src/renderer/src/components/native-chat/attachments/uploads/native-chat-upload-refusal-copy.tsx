import { useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from 'react'
import { RotateCw } from 'lucide-react'
import * as Att from '../../../../../../shared/agent-session/agent-session-attachments'
import { nativeChatTextAttachmentParts } from '../../../../../../shared/native-chat/attachments/native-chat-text-attachment-references'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { describeDropSkipReason } from '@/lib/files/drop/drop-skip-reason-copy'
import { basename } from '@/lib/path'
import { useAppStore } from '@/store'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import { NativeChatComposerHostOfflineContext } from '../../files/NativeChatFileCard'
import { nativeChatAttachFailedNotice } from '../intake/native-chat-attachment-notices'
import * as Drafts from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import * as ComposerInput from '../../composer/editor/native-chat-composer-input'
import { isNativeChatStagedUploadPath } from '@/store/native-chat/drafts/native-chat-draft-attachment-staging'
import * as Staged from '@/store/native-chat/drafts/native-chat-staged-uploads'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import type { NativeChatComposerImageAttachment } from '@/store/native-chat/attachments/native-chat-image-attachment'
import type { StructuredAgentSessionUploadFailureReason } from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
export { NativeChatComposerHostOfflineContext }
type Failed = Extract<Staged.NativeChatStagedUploadState, { status: 'failed' }>
export type IntakeRefusalInput =
  // `maxBytes`: the limit that refused it, when not the upload limit (an inline image's).
  | {
      kind: 'over-limit' | 'missing' | 'permission-denied' | 'timed-out'
      name: string
      maxBytes?: number
    }
  | { kind: 'wsl-offline'; name: string; distro: string }
  | { kind: 'old-host'; environmentId: string }
  | { kind: 'not-attached'; name: string; reason?: string }
export type IntakeRefusal = IntakeRefusalInput & { id: number }
const megabytes = (bytes: number) => `${Math.max(1, Math.ceil(bytes / (1024 * 1024)))} MB`
const EMPTY_REFUSALS: readonly IntakeRefusal[] = []
const EMPTY_FAILED: { path: string; state: Failed }[] = []
const refusalsByScope = new Map<string, readonly IntakeRefusal[]>()
const refusalListeners = new Map<string, Set<() => void>>()
let nextRefusalId = 1
const emitRefusals = (scope: string) => refusalListeners.get(scope)?.forEach((l) => l())
export const getIntakeRefusals = (scope: string) => refusalsByScope.get(scope) ?? EMPTY_REFUSALS
export function addIntakeRefusals(scope: string, items: readonly IntakeRefusalInput[]): void {
  if (!items.length) {
    return
  }
  const cur = [...getIntakeRefusals(scope)]
  for (const item of items) {
    if (
      item.kind === 'old-host' &&
      cur.some((e) => e.kind === 'old-host' && e.environmentId === item.environmentId)
    ) {
      continue
    }
    cur.push({ ...item, id: nextRefusalId++ })
  }
  refusalsByScope.set(scope, cur)
  emitRefusals(scope)
}
export function dismissIntakeRefusal(scope: string, id: number): void {
  const next = getIntakeRefusals(scope).filter((r) => r.id !== id)
  if (next.length) {
    refusalsByScope.set(scope, next)
  } else {
    refusalsByScope.delete(scope)
  }
  emitRefusals(scope)
}
export function dismissOverflowIntakeRefusals(scope: string): void {
  let kept = 0
  const next = getIntakeRefusals(scope).filter((r) => r.kind === 'old-host' || ++kept <= 2)
  refusalsByScope.set(scope, next)
  emitRefusals(scope)
}
export function clearIntakeRefusals(scope: string): void {
  if (refusalsByScope.delete(scope)) {
    emitRefusals(scope)
  }
}
function subscribeIntakeRefusals(scope: string, listener: () => void): () => void {
  let set = refusalListeners.get(scope)
  if (!set) {
    set = new Set()
    refusalListeners.set(scope, set)
  }
  set.add(listener)
  return () => {
    set.delete(listener)
    if (!set.size) {
      refusalListeners.delete(scope)
    }
  }
}
export const defaultUploadHostLabel = (id: string) =>
  selectExecutionHostDisplayLabel(useAppStore.getState(), toRuntimeExecutionHostId(id))
export function openServerUpdateSettings(environmentId: string): void {
  const state = useAppStore.getState()
  state.openSettingsPage()
  state.openSettingsTarget({ pane: 'servers', repoId: null, sectionId: environmentId })
}
const nowrap = (s: string, t?: string, bold?: boolean) => {
  const i = t ? s.indexOf(t) : -1
  return i < 0 || !t ? (
    s
  ) : (
    <>
      {s.slice(0, i)}
      <span className={bold ? 'whitespace-nowrap font-semibold' : 'whitespace-nowrap'}>{t}</span>
      {s.slice(i + t.length)}
    </>
  )
}
export const nativeChatHostOfflineNoticeContent = (text: string, host: string) => nowrap(text, host)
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
    state?.status === 'failed' &&
    state.retryable !== false &&
    !(state.unreachable && ctx?.hostOffline)
      ? state
      : undefined
  const progress = Staged.uploadProgressPercent(state)
  return { ctx, state, progress, failed: Boolean(failedState), failedState }
}
export function nativeChatUploadDeliveryNoticeView(
  f: StructuredAgentSessionUploadFailureReason,
  t: Translate = translate,
  hostLabel = defaultUploadHostLabel
): { text: string; content?: React.ReactNode } {
  if (f === 'stalled') {
    return {
      text: t(
        'components.native-chat.composer.uploadStalled',
        'Upload stalled — check your connection and retry'
      )
    }
  }
  const host = hostLabel(f.environmentId)
  const text = t(
    'components.native-chat.composer.uploadNotSent',
    "Not sent: can't reach {{host}}.",
    { host }
  )
  return { text, content: nowrap(text, host) }
}
function intakeRefusalNotice(
  r: Exclude<IntakeRefusal, { kind: 'old-host' }>,
  onDismiss: () => void,
  t: Translate
): NativeChatComposerNotice {
  const text =
    r.kind === 'over-limit'
      ? t(
          'components.native-chat.composer.uploadTooLarge',
          '{{name}} is too large (max {{limit}})',
          {
            name: r.name,
            limit: megabytes(r.maxBytes ?? Att.AGENT_SESSION_ATTACHMENT_UPLOAD_MAX_BYTES)
          }
        )
      : r.kind === 'missing'
        ? t('components.native-chat.composer.uploadMissing', "{{name}} can't be found", {
            name: r.name
          })
        : r.kind === 'not-attached'
          ? nativeChatAttachFailedNotice([r.name], describeDropSkipReason(r.reason ?? ''))
          : r.kind === 'wsl-offline'
            ? t(
                'components.native-chat.composer.uploadWslOffline',
                "Can't attach {{name}}: Orca no longer opens its project in {{distro}} from Windows. Copy the file to a Windows folder first.",
                { name: r.name, distro: r.distro }
              )
            : t('components.native-chat.composer.uploadUnreadable', "Can't read {{name}}", {
                name: r.name
              })
  return {
    key: `upload-intake:${r.id}`,
    kind: 'error',
    text,
    content: nowrap(text, r.name, true),
    onDismiss
  }
}
export function buildComposerUploadNotices({
  intakeRefusals = EMPTY_REFUSALS,
  entries = EMPTY_FAILED,
  hostOfflineRowShown = false,
  onDismissIntake,
  onDismissOverflow,
  onUpdateHost = openServerUpdateSettings,
  onRetryPath = Staged.retryNativeChatStagedUpload,
  hostLabel = defaultUploadHostLabel,
  t = translate
}: {
  intakeRefusals?: readonly IntakeRefusal[]
  entries?: readonly { path: string; state: Failed }[]
  hostOfflineRowShown?: boolean
  onDismissIntake?: (id: number) => void
  onDismissOverflow?: () => void
  onUpdateHost?: (environmentId: string) => void
  onRetryPath?: (path: string) => void
  hostLabel?: (id: string) => string
  t?: Translate
}): NativeChatComposerNotice[] {
  const notices: NativeChatComposerNotice[] = []
  const fileRefusals = intakeRefusals.filter(
    (r): r is Exclude<IntakeRefusal, { kind: 'old-host' }> => r.kind !== 'old-host'
  )
  const shown = fileRefusals.length > 3 ? fileRefusals.slice(0, 2) : fileRefusals
  for (const r of shown) {
    notices.push(intakeRefusalNotice(r, () => onDismissIntake?.(r.id), t))
  }
  if (fileRefusals.length > 3) {
    const text = t(
      'components.native-chat.composer.uploadMoreNotAttached',
      "{{count}} more files weren't attached",
      { count: fileRefusals.length - 2 }
    )
    notices.push({
      key: 'upload-intake-overflow',
      kind: 'error',
      text,
      content: <span className="text-muted-foreground">{text}</span>,
      onDismiss: () => onDismissOverflow?.()
    })
  }
  for (const r of intakeRefusals) {
    if (r.kind !== 'old-host') {
      continue
    }
    const host = hostLabel(r.environmentId)
    const text = t(
      'components.native-chat.composer.uploadOldHost',
      "{{host}} can't receive files. Update Orca on it.",
      { host }
    )
    notices.push({
      key: `upload-old-host:${r.environmentId}`,
      kind: 'error',
      text,
      content: nowrap(text, host),
      action: {
        label: t('auto.components.settings.serverList.updateMenu', 'Update…'),
        onClick: () => onUpdateHost(r.environmentId)
      },
      onDismiss: () => onDismissIntake?.(r.id)
    })
  }
  for (const { path, state } of entries) {
    if (state.retryable === false || (state.unreachable && hostOfflineRowShown)) {
      continue
    }
    const host = hostLabel(state.owner.environmentId)
    const name = basename(path)
    const reason = state.unreachable
      ? t('components.native-chat.composer.uploadHostUnreachable', "Can't reach {{host}}.", {
          host
        })
      : state.reason
    const text = t(
      'components.native-chat.composer.uploadIncomplete',
      "{{name}} didn't finish uploading. {{reason}}",
      { name, reason }
    )
    const at = text.lastIndexOf(reason)
    notices.push({
      key: `upload-retry:${path}`,
      kind: 'error',
      text,
      content: (
        <>
          {nowrap(text.slice(0, at), name, true)}
          <span className="text-muted-foreground">{nowrap(reason, host)}</span>
          {text.slice(at + reason.length)}
        </>
      ),
      action: {
        label: t('common.retry', 'Retry'),
        title: t('components.native-chat.composer.retryUpload', 'Retry upload'),
        icon: <RotateCw className="size-3" aria-hidden />,
        onClick: () => onRetryPath(path)
      }
    })
  }
  return notices
}
const failedSnapshots = new WeakMap<readonly string[], { path: string; state: Failed }[]>()
function readFailed(paths: readonly string[], scope: string, envId?: string | null, sid?: string) {
  const m = { scope, ...(envId ? { envId } : {}) }
  const next = paths.flatMap((path) => {
    const st = scopedUploadState(Staged.getNativeChatStagedUploadState(path), m)
    return st?.status === 'failed' && (!sid || st.owner.sessionId === sid)
      ? [{ path, state: st }]
      : []
  })
  const cur = failedSnapshots.get(paths)
  return cur?.length === next.length &&
    cur.every((e, i) => e.path === next[i]?.path && e.state === next[i]?.state)
    ? cur
    : (failedSnapshots.set(paths, next), next)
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
      const tr = text[to] === ' ' ? 1 : 0
      const ld = !tr && text[from - 1] === ' ' && (changes.at(-1)?.to ?? 0) < from ? 1 : 0
      changes.push({ from: from - ld, to: to + tr, text: '' })
    }
    off += p.text.length
  }
  const len = text.length - changes.reduce((n, ch) => n + (ch.to - ch.from), 0)
  const caret = Math.min(input?.selectionStart ?? len, len)
  if (
    !changes.length ||
    input?.applyTextEdit?.({ changes, selection: { start: caret, end: caret } })
  ) {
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
  const { imageAttachments: imgs, removeImageAttachment: rmImg } = attachments
  const hostOffline = mentions.notices.some((n) => n.key === 'host-outage')
  useEffect(() => () => clearIntakeRefusals(scopeKey), [scopeKey])
  const intakeSub = useCallback((l: () => void) => subscribeIntakeRefusals(scopeKey, l), [scopeKey])
  const intakeSnap = useCallback(() => getIntakeRefusals(scopeKey), [scopeKey])
  const intakeRefusals = useSyncExternalStore(intakeSub, intakeSnap, () => EMPTY_REFUSALS)
  const pathsKey = useMemo(() => {
    const imgP = imgs.flatMap((i) => (i.path && !i.unavailableName ? [i.path] : []))
    const txtP = nativeChatTextAttachmentParts(draft, true, isNativeChatStagedUploadPath).flatMap(
      (p) => (p.path ? [p.path] : [])
    )
    return [...new Set([...imgP, ...txtP])].join('\0')
  }, [draft, imgs])
  const paths = useMemo(() => (pathsKey ? pathsKey.split('\0') : []), [pathsKey])
  const [envId, sid] = [session?.runtimeEnvironmentId, session?.sessionId]
  const sub = useCallback(
    (l: () => void) => (paths.length ? Staged.subscribeStagedUploadPaths(paths, l) : () => {}),
    [paths]
  )
  const snap = useCallback(
    () => readFailed(paths, scopeKey, envId, sid),
    [paths, scopeKey, envId, sid]
  )
  const failed = useSyncExternalStore(sub, snap, () => EMPTY_FAILED)
  // Old-host (and any rare post-intake permanent refusal) removes the file from the draft and shows its row.
  useEffect(() => {
    const permanent = failed.filter((e) => e.state.retryable === false)
    if (!permanent.length) {
      return
    }
    const targets = new Set(permanent.map((e) => e.path))
    imgs.forEach((i) => i.path && targets.has(i.path) && rmImg(i.id))
    removeTextRefs(scopeKey, textareaRef.current, targets)
    const items: IntakeRefusalInput[] = []
    for (const { path, state } of permanent) {
      Staged.setNativeChatStagedUploadState(path, undefined)
      if (state.refusalKind === 'old-host') {
        items.push({ kind: 'old-host', environmentId: state.owner.environmentId })
      } else if (state.refusalKind === 'missing' || state.refusalKind === 'permission-denied') {
        items.push({ kind: state.refusalKind, name: basename(path) })
      } else {
        items.push({ kind: 'not-attached', name: basename(path), reason: state.refusalKind })
      }
    }
    addIntakeRefusals(scopeKey, items)
  }, [failed, imgs, rmImg, scopeKey, textareaRef])
  const onDismissIntake = useCallback(
    (id: number) => dismissIntakeRefusal(scopeKey, id),
    [scopeKey]
  )
  const onDismissOverflow = useCallback(() => dismissOverflowIntakeRefusals(scopeKey), [scopeKey])
  const uploadNotices = useMemo(
    () =>
      buildComposerUploadNotices({
        intakeRefusals,
        entries: failed,
        hostOfflineRowShown: hostOffline,
        onDismissIntake,
        onDismissOverflow,
        t
      }),
    [intakeRefusals, failed, hostOffline, onDismissIntake, onDismissOverflow, t]
  )
  const uploadCtx = useMemo(() => ({ hostOffline, scope: scopeKey }), [hostOffline, scopeKey])
  const clearRefusals = useCallback(() => clearIntakeRefusals(scopeKey), [scopeKey])
  const notices = uploadNotices.length ? [...mentions.notices, ...uploadNotices] : mentions.notices
  return { notices, uploadCtx, clearRefusals }
}
