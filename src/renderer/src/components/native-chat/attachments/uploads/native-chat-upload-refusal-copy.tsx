import { createContext, useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { RotateCw } from 'lucide-react'
import {
  AGENT_SESSION_ATTACHMENT_MAX_BYTES,
  formatByteCeiling
} from '../../../../../../shared/agent-session/agent-session-attachments'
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

export const NativeChatComposerHostOfflineContext = createContext(false)
type Failed = Extract<Staged.NativeChatStagedUploadState, { status: 'failed' }>
const COPY = {
  metaMissing: 'Not found',
  metaDenied: 'No access',
  metaNotSent: 'Not sent',
  overLimitTail: 'is {{size}}, over the {{limit}} limit.',
  missingTail: 'is no longer at its original path.',
  deniedLead: "Orca can't read",
  oldHostLead: '{{hostName}} needs a newer Orca to receive',
  oldHostMany: '{{hostName}} needs a newer Orca to receive files.',
  disconnectTail: "didn't finish uploading.",
  disconnectNext: "Can't reach {{hostName}}.",
  deliveryDisconnect: "Not sent: can't reach {{hostName}}.",
  overLimitNext: 'Remove it or attach a smaller copy.',
  overLimitEdit: 'Edit to remove it or attach a smaller copy.',
  missingNext: 'Remove it or attach it again.',
  missingEdit: 'Edit to remove it or attach it again.',
  deniedNext: 'Allow Orca to read it, then attach it again.',
  deniedEdit: 'Allow Orca to read it, then edit to attach it again.',
  oldHostNext: 'Update Orca there, then attach it again.',
  oldHostEdit: 'Update Orca there, then edit to attach it again.',
  otherNext: 'Remove it or attach another file.'
} as const
const c = (t: Translate, id: keyof typeof COPY, vars?: Record<string, string>) =>
  t(`components.native-chat.uploadRefusal.${id}`, COPY[id], vars)
const LIMIT = formatByteCeiling(AGENT_SESSION_ATTACHMENT_MAX_BYTES)
export const defaultUploadHostLabel = (id: string) =>
  selectExecutionHostDisplayLabel(useAppStore.getState(), toRuntimeExecutionHostId(id))

export function nativeChatUploadCardMeta(
  path: string,
  state?: Staged.NativeChatStagedUploadState,
  t: Translate = translate
): string {
  const type = nativeChatFileType(path)
  if (state?.status === 'uploading') {
    return `${t('components.native-chat.composer.uploadingLabel', 'Uploading')} ${Staged.uploadProgressPercent(state) ?? 0}%`
  }
  if (state?.status !== 'failed' || state.retryable !== false) {
    return type
  }
  const k = state.refusalKind
  return `${type} · ${k === 'over-limit' && state.byteLength !== undefined ? formatByteCeiling(state.byteLength) : c(t, k === 'missing' ? 'metaMissing' : k === 'permission-denied' ? 'metaDenied' : 'metaNotSent')}`
}

function refusalParts(
  kind: Failed['refusalKind'],
  file: string | null,
  reason: string,
  bytes: number | undefined,
  hostName: string,
  deliv: boolean,
  t: Translate
): [string, string | null, string, string] {
  if (kind === 'over-limit' && bytes !== undefined && file) {
    const tail = ` ${c(t, 'overLimitTail', { size: formatByteCeiling(bytes), limit: LIMIT })}`
    return ['', file, tail, c(t, deliv ? 'overLimitEdit' : 'overLimitNext')]
  }
  if (kind === 'missing' && file) {
    return ['', file, ` ${c(t, 'missingTail')}`, c(t, deliv ? 'missingEdit' : 'missingNext')]
  }
  if (kind === 'permission-denied' && file) {
    return [`${c(t, 'deniedLead')} `, file, '.', c(t, deliv ? 'deniedEdit' : 'deniedNext')]
  }
  if (kind === 'old-host') {
    const next = c(t, deliv ? 'oldHostEdit' : 'oldHostNext')
    return file
      ? [`${c(t, 'oldHostLead', { hostName })} `, file, '.', next]
      : [c(t, 'oldHostMany', { hostName }), null, '', next]
  }
  return file ? ['', file, `: ${reason}`, deliv ? '' : c(t, 'otherNext')] : [reason, null, '', '']
}

export function nativeChatUploadDeliveryNoticeText(
  f: StructuredAgentSessionUploadFailureReason,
  t: Translate = translate,
  hostLabel = defaultUploadHostLabel
): string {
  if (f === 'stalled') {
    return t(
      'components.native-chat.composer.uploadStalledShort',
      'Upload stalled. Check your connection.'
    )
  }
  if (f.retryable) {
    return f.unreachable && f.environmentId
      ? c(t, 'deliveryDisconnect', { hostName: hostLabel(f.environmentId) })
      : t('components.native-chat.composer.uploadFailed', 'Upload failed')
  }
  const file =
    f.kind === 'old-host' && (f.fileCount ?? 0) > 1
      ? null
      : f.sourcePath
        ? basename(f.sourcePath)
        : null
  const host = f.environmentId ? hostLabel(f.environmentId) : 'The host'
  const [b, bold, a, n] = refusalParts(f.kind, file, f.reason, f.byteLength, host, true, t)
  return `Not sent: ${b}${bold ?? ''}${a}${n ? ` ${n}` : ''}`
}

const noticeBody = ([b, bold, a, n]: [string, string | null, string, string]) => ({
  text: `${b}${bold ?? ''}${a} ${n}`,
  content: (
    <>
      {b}
      {bold ? <strong className="font-semibold">{bold}</strong> : null}
      {a} <span className="text-muted-foreground">{n}</span>
    </>
  )
})

export function buildComposerUploadNotices({
  entries,
  hostOfflineRowShown,
  onRemovePaths,
  onRetryPath = Staged.retryNativeChatStagedUpload,
  hostLabel = defaultUploadHostLabel,
  t = translate
}: {
  entries: readonly { path: string; state: Failed }[]
  hostOfflineRowShown: boolean
  onRemovePaths: (paths: readonly string[]) => void
  onRetryPath?: (path: string) => void
  hostLabel?: (id: string) => string
  t?: Translate
}): NativeChatComposerNotice[] {
  const notices: NativeChatComposerNotice[] = []
  const oldHosts = new Map<string, string[]>()
  for (const { path, state } of entries) {
    if (state.unreachable && hostOfflineRowShown) {
      continue
    }
    const envId = state.owner.environmentId
    if (state.retryable === false && state.refusalKind === 'old-host') {
      oldHosts.set(envId, [...(oldHosts.get(envId) ?? []), path])
      continue
    }
    const hostName = hostLabel(envId)
    const refusal = state.retryable === false
    const name = basename(path)
    const parts: [string, string | null, string, string] = refusal
      ? refusalParts(state.refusalKind, name, state.reason, state.byteLength, hostName, false, t)
      : [
          '',
          name,
          ` ${c(t, 'disconnectTail')}`,
          state.unreachable ? c(t, 'disconnectNext', { hostName }) : state.reason
        ]
    notices.push({
      key: `${refusal ? 'upload-refusal' : 'upload-retry'}:${path}`,
      kind: 'error',
      ...noticeBody(parts),
      action: refusal
        ? { label: t('common.remove', 'Remove'), onClick: () => onRemovePaths([path]) }
        : {
            label: t('common.retry', 'Retry'),
            icon: <RotateCw className="size-3" aria-hidden />,
            onClick: () => onRetryPath(path)
          }
    })
  }
  for (const [envId, paths] of oldHosts) {
    const file = paths.length === 1 ? basename(paths[0]!) : null
    notices.push({
      key: `upload-old-host:${envId}:${file ?? 'many'}`,
      kind: 'error',
      ...noticeBody(refusalParts('old-host', file, '', undefined, hostLabel(envId), false, t)),
      action: { label: t('common.remove', 'Remove'), onClick: () => onRemovePaths(paths) }
    })
  }
  return notices
}

export function useUploadNotices(
  scopeKey: string,
  draft: string,
  attachments: {
    imageAttachments: readonly NativeChatComposerImageAttachment[]
    removeImageAttachment: (id: string) => void
  },
  notices: readonly NativeChatComposerNotice[],
  textareaRef: { current: ComposerInput.NativeChatComposerInput | null }
) {
  const t = useTranslate()
  const hostOfflineRowShown = notices.some((n) => n.kind === 'host')
  const onRemovePaths = useCallback(
    (targetPaths: readonly string[]) => {
      const targets = new Set(targetPaths)
      attachments.imageAttachments.forEach(
        (i) => i.path && targets.has(i.path) && attachments.removeImageAttachment(i.id)
      )
      const cur = Drafts.readNativeChatComposerDraft(scopeKey)
      const parts = cur.text.includes('@')
        ? nativeChatTextAttachmentParts(cur.text, true, (p) => targets.has(p))
        : []
      if (!parts.some((p) => p.path !== undefined)) {
        return
      }
      const next = parts
        .map((p) => (p.path === undefined ? p.text : ''))
        .join('')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/[ \t]+(\r?\n)/g, '$1')
        .trim()
      Drafts.updateNativeChatComposerDraft(
        scopeKey,
        { text: next, document: undefined },
        'immediate'
      )
      if (textareaRef.current) {
        ComposerInput.writeNativeChatComposerText(textareaRef.current, next, next.length)
      }
    },
    [scopeKey, attachments, textareaRef]
  )
  const paths = useMemo(
    () => [
      ...new Set([
        ...attachments.imageAttachments.flatMap((i) =>
          i.path && !i.unavailableName ? [i.path] : []
        ),
        ...(draft.includes('@')
          ? nativeChatTextAttachmentParts(draft, true, isNativeChatStagedUploadPath).flatMap((p) =>
              p.path ? [p.path] : []
            )
          : [])
      ])
    ],
    [draft, attachments.imageAttachments]
  )
  const subscribe = useCallback(
    (l: () => void) => (paths.length ? Staged.subscribeStagedUploadPaths(paths, l) : () => {}),
    [paths]
  )
  const snap = useRef<{ p: readonly string[]; e: { path: string; state: Failed }[] }>({
    p: [],
    e: []
  })
  const failed = useSyncExternalStore(
    subscribe,
    () => {
      const next = paths.flatMap((path) => {
        const st = Staged.getNativeChatStagedUploadState(path)
        return st?.status === 'failed' ? [{ path, state: st }] : []
      })
      const cur = snap.current
      return cur.p === paths &&
        cur.e.length === next.length &&
        cur.e.every((e, i) => e.path === next[i]?.path && e.state === next[i]?.state)
        ? cur.e
        : (snap.current = { p: paths, e: next }).e
    },
    () => []
  )
  const uploadNotices = useMemo(
    () => buildComposerUploadNotices({ entries: failed, hostOfflineRowShown, onRemovePaths, t }),
    [failed, hostOfflineRowShown, onRemovePaths, t]
  )
  return {
    notices: uploadNotices.length ? [...notices, ...uploadNotices] : notices,
    hostOfflineRowShown,
    hasPermanentRefusal: failed.some((e) => e.state.retryable === false)
  }
}
