import type { AppState } from '@/store/types'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  WORKTREE_OWNER_NOT_READY_ERROR,
  WORKTREE_OWNER_UNREACHABLE_ERROR,
  type FileContent,
  type InFlightContentRead
} from './editor-panel-content-types'
import type { EditorPanelContentLoadOptions } from '../external-changes/useEditorPanelExternalContentEvents'
import { toRemoteRuntimeClientErrorLike } from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import * as wo from '@/diagnostics/telemetry/workflow-outcomes'

const inFlightFileReads = new Map<string, InFlightContentRead<FileContent>>()
const MISSING_RE = /\b(?:enoent|no such file or directory|file not found|does not exist)\b/i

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

type ReadState = Pick<AppState, 'openFiles' | 'settings'> & Partial<Pick<AppState, 'editorDrafts'>>
const isCleanExt = (o: EditorPanelContentLoadOptions | undefined, s: ReadState, id: string) =>
  o?.externalEventGeneration !== undefined &&
  !s.openFiles.find((f) => f.id === id)?.isDirty &&
  s.editorDrafts?.[id] === undefined

export function observeExternalReadError(
  op: 'content' | 'diff',
  opts: EditorPanelContentLoadOptions | undefined,
  state: ReadState,
  id: string,
  err: unknown,
  loadCode?: string
): void {
  try {
    const t = state.settings?.telemetry
    if (!isCleanExt(opts, state, id) || !wo.hasEditorExternalRefreshFailureSlot(t, op)) {
      return
    }
    const rep = toRemoteRuntimeClientErrorLike(err)
    const code = (loadCode ?? rep.code ?? '').toLowerCase()
    const raw = unwrapIpcErrorMessage(rep.message) ?? rep.message
    const r =
      wo.classifyTransportError(err, raw, code) ||
      ((raw === WORKTREE_OWNER_NOT_READY_ERROR || raw === WORKTREE_OWNER_UNREACHABLE_ERROR) &&
        'offline') ||
      ((/^(?:enoent|not_found|selector_not_found)$/.test(code) || MISSING_RE.test(raw)) &&
        'missing') ||
      null
    if (op === 'content') {
      wo.recordEditorRefresh(t, 'content', 'failed', r ?? 'read_failed')
    } else {
      wo.recordEditorRefresh(t, 'diff', 'failed', r ?? 'diff_failed')
    }
  } catch {}
}

export function observeExternalReadSuccess(
  op: 'content' | 'diff',
  opts: EditorPanelContentLoadOptions | undefined,
  state: ReadState,
  id: string,
  res: { loadError?: string; loadErrorCode?: string }
): void {
  if (res.loadError !== undefined) {
    observeExternalReadError(op, opts, state, id, res.loadError, res.loadErrorCode)
  } else if (isCleanExt(opts, state, id)) {
    wo.recordEditorRefresh(state.settings?.telemetry, op, 'success')
  }
}
