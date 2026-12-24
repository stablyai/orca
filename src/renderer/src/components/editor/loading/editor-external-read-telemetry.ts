import type { AppState } from '@/store/types'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE } from '@/runtime/files/reads/runtime-paged-file-read'
import {
  WORKTREE_OWNER_NOT_READY_ERROR,
  WORKTREE_OWNER_UNREACHABLE_ERROR,
  type DiffContent,
  type FileContent
} from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { toRemoteRuntimeClientErrorLike } from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'

const MISSING_RE = /\b(?:enoent|no such file or directory|file not found|does not exist)\b/i
const UNSUP_RE =
  /^(?:file_too_large|File too large: .* exceeds .* limit|Remote file is too large to open in the editor \(\d+ bytes\)|This diff is too large to open over a remote connection\.)$/
type Ext = EditorPanelContentLoadOptions | undefined
type Op = 'content' | 'diff'
type ReadState = Pick<AppState, 'openFiles' | 'settings'> &
  Partial<Pick<AppState, 'editorDrafts' | 'editorBufferIdOf' | 'editorBufferViews'>>

function isCleanLiveTab(s: ReadState, id: string): boolean {
  const { editorBufferIdOf, editorBufferViews, editorDrafts, openFiles } = s
  const idx = editorBufferIdOf && editorBufferViews ? { editorBufferIdOf, editorBufferViews } : null
  const sibs = idx ? editorBufferSiblingViewIds(idx, id) : [id]
  return (
    openFiles.some((f) => f.id === id) &&
    !openFiles.some((f) => sibs.includes(f.id) && (f.isDirty || editorDrafts?.[f.id] !== undefined))
  )
}
export function observeExternalReadError(
  op: Op,
  opts: Ext,
  s: ReadState,
  id: string,
  err: unknown,
  loadCode?: string
): void {
  try {
    const t = opts?.externalEventGeneration !== undefined ? s.settings?.telemetry : undefined
    const [ok, fail] = [
      wo.hasEditorExternalRefreshSlot(t, op, 'success'),
      wo.hasEditorExternalRefreshSlot(t, op, 'failed')
    ]
    if (!ok && !fail) {
      return
    }
    const rep = toRemoteRuntimeClientErrorLike(err)
    const code = (loadCode ?? rep.code ?? '').toLowerCase()
    const raw = unwrapIpcErrorMessage(rep.message) ?? rep.message
    const unsup =
      /^(?:diff|file)_too_large$/.test(code) ||
      UNSUP_RE.test(raw) ||
      raw === REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE
    if (!(unsup ? ok : fail) || !isCleanLiveTab(s, id)) {
      return
    }
    if (unsup) {
      return wo.recordEditorRefresh(t, op, 'unsupported')
    }
    const off = raw === WORKTREE_OWNER_NOT_READY_ERROR || raw === WORKTREE_OWNER_UNREACHABLE_ERROR
    const msg = wo.stripQuotedErrorPaths(raw)
    const miss = /^(?:enoent|not_found|selector_not_found)$/.test(code) || MISSING_RE.test(msg)
    const r = (miss && 'missing') || wo.classifyTransportError(err, msg, code) || (off && 'offline')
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
  res: FileContent | DiffContent
): void {
  if (res.loadError !== undefined) {
    return observeExternalReadError(
      op,
      opts,
      s,
      id,
      res.loadError,
      'loadErrorCode' in res ? res.loadErrorCode : undefined
    )
  }
  const t = opts?.externalEventGeneration !== undefined ? s.settings?.telemetry : undefined
  if (wo.hasEditorExternalRefreshSlot(t, op, 'success') && isCleanLiveTab(s, id)) {
    const unsup =
      op === 'diff' &&
      (('tooLarge' in res && res.tooLarge === true) ||
        ('tooLargeForConnection' in res && res.tooLargeForConnection === true) ||
        ('largeDiffRenderLimit' in res && res.largeDiffRenderLimit?.limited === true))
    wo.recordEditorRefresh(t, op, unsup ? 'unsupported' : 'success')
  }
}
