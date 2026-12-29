import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { SESSION_TAB_EDITOR_CLOSE_CONSENT_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import { readCachedRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import type { EditorCloseConsent } from '#shared/workspace-layout/client-views/editor-close-consent'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import { recordWebSessionCloseIntent } from './web-session-close-intent'
import { isServerFrameDrawnWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { isRowlessDiffView } from '../../../../../shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import { toHostSessionTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export type MirroredEditorCloseState = WorktreeOperationRouteState & {
  openFiles: readonly OpenFile[]
  unifiedTabsByWorktree: Record<string, Tab[]>
}

function mirroredEditorCloseTarget(
  state: MirroredEditorCloseState,
  fileId: string,
  tabId?: string,
  workspaceId?: string
) {
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  const worktreeId = workspaceId ?? file?.worktreeId
  if (!worktreeId) {
    return null
  }
  // A server's frames list only its own tabs, so every editor tab they draw is the server's.
  const frameDrawn =
    file?.runtimeEnvironmentId != null &&
    isServerFrameDrawnWorkspace(file.runtimeEnvironmentId, worktreeId)
  if (!file || (!file.mirroredFromRuntimeSession && !frameDrawn)) {
    return null
  }
  // Only legacy records need catalog inference; snapshots capture their authoritative runtime owner.
  const runtimeEnvironmentId =
    file.runtimeEnvironmentId === undefined
      ? // Why: closing on a guessed twin would retire the other host's tab; the local close still runs.
        runtimeEnvironmentIdUnlessTwin(state, worktreeId, 'close a mirrored editor tab on its host')
      : file.runtimeEnvironmentId
  if (!runtimeEnvironmentId?.trim()) {
    return null
  }
  // A mirrored unified tab carries the host's tab id as `id` and the local file id as `entityId`; the host close RPC resolves by id.
  const unifiedTabs = (state.unifiedTabsByWorktree[worktreeId] ?? []).filter(
    (tab) =>
      (tab.contentType === 'editor' || tab.contentType === 'diff') &&
      tab.entityId === fileId &&
      (tabId === undefined || tab.id === tabId) &&
      // A combined diff has no session row: its close goes by the server's layout (#68892), and a
      // tab_not_found here would redraw it. Read from the file as the close found it: this runs
      // after the frame dropped the tab, when the server's frames no longer hold it.
      !(frameDrawn && tab.contentType === 'diff' && isRowlessDiffView(file))
  )
  if (unifiedTabs.length === 0) {
    return null
  }
  return { runtimeEnvironmentId, frameDrawn, unifiedTabs }
}

// Check before clearing the draft or sending a layout command. Legacy force also discards drafts.
export function canCloseMirroredEditorWithConsent(
  state: MirroredEditorCloseState,
  fileId: string,
  tabId?: string,
  workspaceId?: string
): boolean {
  const target = mirroredEditorCloseTarget(state, fileId, tabId, workspaceId)
  if (!target) {
    return true
  }
  const capability = SESSION_TAB_EDITOR_CLOSE_CONSENT_RUNTIME_CAPABILITY
  const supported = readCachedRuntimeEnvironmentCapability(target.runtimeEnvironmentId, capability)
  if (supported === true) {
    return true
  }
  const updateHost = translate(
    'editor.close.updateHost',
    'Update Orca on the workspace host to close this file safely.'
  )
  if (supported === false) {
    toast.error(updateHost)
  } else {
    // Don't replay a discard after a probe: the user may have edited the file meanwhile.
    void import('@/runtime/rpc/compatibility/runtime-capability-proof')
      .then(({ runtimeEnvironmentSupportsCapability }) =>
        runtimeEnvironmentSupportsCapability(target.runtimeEnvironmentId, capability)
      )
      .then((available) => {
        if (available) {
          toast.info(
            translate('editor.close.retry', 'Workspace host verified. Try closing the tab again.')
          )
        } else {
          toast.error(updateHost)
        }
      })
      .catch(() => {
        toast.error(
          translate(
            'editor.close.checkHost',
            'Could not verify the workspace host. Reconnect and try again.'
          )
        )
      })
  }
  return false
}

// Mirrored editors republish after local-only close; host RPC retires its tab and intent suppresses stale snapshots. Callers still close locally; only mirrored/frame-drawn files notify the host.
export function notifyHostOfMirroredEditorClose(
  state: MirroredEditorCloseState,
  worktreeId: string | null | undefined,
  fileId: string,
  /** Limits the close to this one view of the file. */
  tabId?: string,
  editorClose?: EditorCloseConsent
): boolean {
  if (!worktreeId) {
    return false
  }
  const target = mirroredEditorCloseTarget(state, fileId, tabId, worktreeId)
  if (!target) {
    return false
  }
  const { runtimeEnvironmentId, frameDrawn, unifiedTabs } = target
  // Record intent before dynamic import or intervening snapshots flash the old path back; RPC re-records idempotently.
  for (const tab of frameDrawn ? [] : unifiedTabs) {
    recordWebSessionCloseIntent(
      { environmentId: runtimeEnvironmentId },
      worktreeId,
      toHostSessionTabId(tab.id),
      Date.now()
    )
  }
  // Lazy import avoids editor-slice → session → store cyclic initialization in full-suite order.
  void import('../actions/web-runtime-session-tab-lifecycle').then(
    ({ closeWebRuntimeSessionTab }) =>
      Promise.all(
        unifiedTabs.map((tab) =>
          closeWebRuntimeSessionTab({
            worktreeId,
            tabId: tab.id,
            environmentId: runtimeEnvironmentId,
            reason: 'user',
            ...(editorClose?.pinConfirmed || editorClose?.discardUnsavedDraft
              ? { editorClose }
              : {})
          })
        )
      )
  )
  return true
}
