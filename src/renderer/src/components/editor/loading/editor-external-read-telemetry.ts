import type { AppState } from '@/store/types'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE } from '@/runtime/files/reads/runtime-paged-file-read'
import * as ct from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { toRemoteRuntimeClientErrorLike } from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'

const MISSING_RE = /\b(?:enoent|no such file or directory|file not found|does not exist)\b/i
const UNSUP_RE =
  /^(?:file_too_large|File too large: .* exceeds .* limit|Remote file is too large to open in the editor \(\d+ bytes\)|This diff is too large to open over a remote connection\.)$/
const POSIX_PREFIX_RE =
  /^(?:Error:\s*)?(enoent|eacces|eperm|etimedout|econnreset|econnrefused|enotfound|ehostunreach|enetunreach|epipe|eai_again|eio|enotdir|eisdir|ebusy|emfile|enospc|erofs|eloop|enametoolong|einval|exdev)\b/i
const POSIX_OFFLINE_RE =
  /^(?:econnreset|econnrefused|enotfound|ehostunreach|enetunreach|epipe|eai_again)$/
const POSIX_FAIL_RE =
  /^(?:eio|enotdir|eisdir|ebusy|emfile|enospc|erofs|eloop|enametoolong|einval|exdev)$/
type Ext = EditorPanelContentLoadOptions | undefined
type Op = 'content' | 'diff'
type ReadState = Pick<AppState, 'openFiles' | 'settings'> &
  Partial<Pick<AppState, 'editorDrafts' | 'editorBufferIdOf' | 'editorBufferViews'>>

function findCleanLiveTab(s: ReadState, id: string) {
  const { editorBufferIdOf, editorBufferViews, editorDrafts, openFiles } = s
  const tab = openFiles.find((f) => f.id === id)
  const idx = editorBufferIdOf && editorBufferViews ? { editorBufferIdOf, editorBufferViews } : null
  const sibs = idx ? editorBufferSiblingViewIds(idx, id) : [id]
  return tab &&
    !openFiles.some((f) => sibs.includes(f.id) && (f.isDirty || editorDrafts?.[f.id] !== undefined))
    ? tab
    : undefined
}
const scrubKnownPath = (text: string, p?: string): string =>
  p
    ? text
        .replaceAll(p, '')
        .replaceAll(p.replaceAll('\\', '/'), '')
        .replaceAll(p.replaceAll('/', '\\'), '')
    : text
const withMsg = (e: unknown, m: string): unknown =>
  e && typeof e === 'object' ? Object.create(e, { message: { value: m, enumerable: true } }) : m
const classifyCode = (c: string) =>
  (c &&
    ((/^(?:enoent|not_found|selector_not_found)$/.test(c) && ('missing' as const)) ||
      (/^(?:eacces|eperm)$/.test(c) && ('permission' as const)) ||
      (c === 'etimedout' && ('timeout' as const)) ||
      (POSIX_OFFLINE_RE.test(c) && ('offline' as const)) ||
      (POSIX_FAIL_RE.test(c) && ('fail' as const)))) ||
  null
export function observeExternalReadError(
  op: Op,
  opts: Ext,
  s: ReadState,
  id: string,
  err: unknown,
  loadCode?: string,
  filePath?: string
): void {
  try {
    const t = opts?.externalEventGeneration !== undefined ? s.settings?.telemetry : undefined
    const ok = wo.hasEditorExternalRefreshSlot(t, op, 'success')
    const fail = wo.hasEditorExternalRefreshSlot(t, op, 'failed')
    if (!ok && !fail) {
      return
    }
    const rep = toRemoteRuntimeClientErrorLike(err)
    const rc = err && typeof err === 'object' && 'code' in err ? err.code : ''
    const code = (loadCode ?? rep.code ?? (typeof rc === 'string' ? rc : '')).toLowerCase()
    const raw = unwrapIpcErrorMessage(rep.message) ?? rep.message
    const unsup =
      /^(?:diff|file)_too_large$/.test(code) ||
      UNSUP_RE.test(raw) ||
      raw === REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE
    const tab = (unsup ? ok : fail) ? findCleanLiveTab(s, id) : undefined
    if (!tab) {
      return
    }
    if (unsup) {
      return wo.recordEditorRefresh(t, op, 'unsupported')
    }
    const off =
      raw === ct.WORKTREE_OWNER_NOT_READY_ERROR || raw === ct.WORKTREE_OWNER_UNREACHABLE_ERROR
    const p = filePath ?? tab.filePath
    const msg = scrubKnownPath(raw, p)
    const errMsg = raw === rep.message ? msg : scrubKnownPath(rep.message, p)
    const scrubbedErr = errMsg === rep.message ? err : withMsg(err, errMsg)
    const explicit =
      classifyCode(code) ?? classifyCode(POSIX_PREFIX_RE.exec(raw)?.[1]?.toLowerCase() ?? '')
    const r =
      explicit === 'fail'
        ? null
        : explicit ||
          (MISSING_RE.test(msg) && 'missing') ||
          wo.classifyTransportError(scrubbedErr, msg, code) ||
          (off && 'offline')
    wo.recordEditorRefresh(
      t,
      ...(op === 'content'
        ? (['content', 'failed', r || 'read_failed'] as const)
        : (['diff', 'failed', r || 'diff_failed'] as const))
    )
  } catch {}
}
export function observeExternalReadSuccess(
  op: Op,
  opts: Ext,
  s: ReadState,
  id: string,
  res: ct.FileContent | ct.DiffContent,
  filePath?: string
): void {
  if (res.loadError !== undefined) {
    const loadCode = 'loadErrorCode' in res ? res.loadErrorCode : undefined
    return observeExternalReadError(op, opts, s, id, res.loadError, loadCode, filePath)
  }
  const t = opts?.externalEventGeneration !== undefined ? s.settings?.telemetry : undefined
  if (wo.hasEditorExternalRefreshSlot(t, op, 'success') && findCleanLiveTab(s, id)) {
    const unsup =
      op === 'diff' &&
      (('tooLarge' in res && res.tooLarge === true) ||
        ('tooLargeForConnection' in res && res.tooLargeForConnection === true) ||
        ('largeDiffRenderLimit' in res && res.largeDiffRenderLimit?.limited === true))
    wo.recordEditorRefresh(t, op, unsup ? 'unsupported' : 'success')
  }
}
