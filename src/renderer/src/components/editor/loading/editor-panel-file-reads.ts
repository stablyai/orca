import type { AppState } from '@/store/types'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE } from '@/runtime/files/reads/runtime-paged-file-read'
import {
  WORKTREE_OWNER_NOT_READY_ERROR,
  WORKTREE_OWNER_UNREACHABLE_ERROR,
  type DiffContent,
  type FileContent,
  type InFlightContentRead
} from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { toRemoteRuntimeClientErrorLike } from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'

const inFlightFileReads = new Map<string, InFlightContentRead<FileContent>>()
const MISSING_RE = /\b(?:enoent|no such file or directory|file not found|does not exist)\b/i
const UNSUP_RE =
  /^(?:file_too_large|File too large: .* exceeds .* limit|Remote file is too large to open in the editor \(\d+ bytes\)|This diff is too large to open over a remote connection\.)$/

export function readEditorPanelFileContent(
  key: string,
  options: EditorPanelContentLoadOptions | undefined,
  startRead: () => Promise<FileContent>
): Promise<FileContent> {
  const registeredRead = inFlightFileReads.get(key)
  if (
    options?.force &&
    (options.externalEventGeneration === undefined ||
      registeredRead?.externalEventGeneration !== options.externalEventGeneration)
  ) {
    // Forced reloads must bypass reads started before the external change.
    inFlightFileReads.delete(key)
  }
  let pending = inFlightFileReads.get(key)
  if (!pending) {
    const promise = startRead()
    pending = { externalEventGeneration: options?.externalEventGeneration, promise }
    inFlightFileReads.set(key, pending)
    queueMicrotask(() => {
      if (inFlightFileReads.get(key) === pending) {
        inFlightFileReads.delete(key)
      }
    })
  }
  return pending.promise
}

export function renewServedTerminalArtifactGrant(
  state: Pick<AppState, 'openFiles' | 'setTerminalArtifactGrant'>,
  id: string,
  readId?: string,
  servedId?: string,
  readOnly?: boolean
): void {
  const tab = state.openFiles.find((f) => f.id === id)?.terminalArtifactGrantId
  if (servedId && !readOnly && tab === readId && tab && servedId !== tab) {
    state.setTerminalArtifactGrant(id, servedId)
  }
}

type Ext = EditorPanelContentLoadOptions | undefined
type Op = 'content' | 'diff'
type ReadState = Pick<AppState, 'openFiles' | 'settings'> &
  Partial<Pick<AppState, 'editorDrafts' | 'editorBufferIdOf' | 'editorBufferViews'>>

function isCleanLiveTab(s: ReadState, id: string): boolean {
  const { editorBufferIdOf, editorBufferViews, editorDrafts, openFiles } = s
  if (!openFiles.some((f) => f.id === id)) {
    return false
  }
  const idx = editorBufferIdOf && editorBufferViews ? { editorBufferIdOf, editorBufferViews } : null
  const sibs = idx ? editorBufferSiblingViewIds(idx, id) : [id]
  return !openFiles.some(
    (f) => sibs.includes(f.id) && (f.isDirty || editorDrafts?.[f.id] !== undefined)
  )
}
export function observeExternalReadError(
  op: Op,
  opts: Ext,
  s: ReadState,
  id: string,
  err: unknown,
  loadCode?: string
) {
  try {
    const t = opts?.externalEventGeneration !== undefined ? s.settings?.telemetry : undefined
    const ok = wo.hasEditorExternalRefreshSlot(t, op, 'success')
    const fail = wo.hasEditorExternalRefreshSlot(t, op, 'failed')
    if ((!ok && !fail) || !isCleanLiveTab(s, id)) {
      return
    }
    const rep = toRemoteRuntimeClientErrorLike(err)
    const code = (loadCode ?? rep.code ?? '').toLowerCase()
    const raw = unwrapIpcErrorMessage(rep.message) ?? rep.message
    const isSize = /^(?:diff|file)_too_large$/.test(code) || UNSUP_RE.test(raw)
    if (isSize || raw === REMOTE_FILE_PAGED_READ_UNSUPPORTED_MESSAGE) {
      return ok ? wo.recordEditorRefresh(t, op, 'unsupported') : undefined
    }
    if (fail) {
      const off = raw === WORKTREE_OWNER_NOT_READY_ERROR || raw === WORKTREE_OWNER_UNREACHABLE_ERROR
      const miss = /^(?:enoent|not_found|selector_not_found)$/.test(code) || MISSING_RE.test(raw)
      const r =
        wo.classifyTransportError(err, raw, code) || (off && 'offline') || (miss && 'missing')
      wo.recordEditorRefresh(
        t,
        ...(op === 'content'
          ? (['content', 'failed', r || 'read_failed'] as const)
          : (['diff', 'failed', r || 'diff_failed'] as const))
      )
    }
  } catch {}
}
export function observeExternalReadSuccess(
  op: Op,
  opts: Ext,
  s: ReadState,
  id: string,
  res: FileContent | DiffContent
) {
  if (opts?.externalEventGeneration === undefined) {
    return
  }
  if (res.loadError !== undefined) {
    const code = 'loadErrorCode' in res ? res.loadErrorCode : undefined
    return observeExternalReadError(op, opts, s, id, res.loadError, code)
  }
  const t = s.settings?.telemetry
  if (wo.hasEditorExternalRefreshSlot(t, op, 'success') && isCleanLiveTab(s, id)) {
    const unsup =
      op === 'diff' &&
      (('tooLarge' in res && res.tooLarge === true) ||
        ('tooLargeForConnection' in res && res.tooLargeForConnection === true) ||
        ('largeDiffRenderLimit' in res && res.largeDiffRenderLimit?.limited === true))
    wo.recordEditorRefresh(t, op, unsup ? 'unsupported' : 'success')
  }
}
