import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import {
  captureWebSessionIntentOwner,
  matchesWebSessionIntentOwner
} from '../identity/web-runtime-session-environment'
import { recordWebSessionCloseIntent } from './web-session-close-intent'
import { isServerFrameDrawnWorkspace } from '../frame-drawn/frame-drawn-server-workspace-set'
import { isRowlessDiffView } from '../../../../../shared/workspace-layout/published-layout/session-tabs-rowless-tabs'
import { toHostSessionTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import type { SessionTabCloseConsent } from '#shared/workspace-layout/client-views/session-tab-close'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'

export type MirroredEditorCloseState = WorktreeOperationRouteState & {
  openFiles: readonly OpenFile[]
  unifiedTabsByWorktree: Record<string, Tab[]>
}

// Mirrored editors republish after local-only close; host RPC retires its tab and intent suppresses stale snapshots. Callers still close locally; only mirrored/frame-drawn files notify the host.
export function notifyHostOfMirroredEditorClose(
  state: MirroredEditorCloseState,
  worktreeId: string | null | undefined,
  fileId: string,
  /** Limits the close to this one view of the file. */
  tabId?: string,
  options?: SessionTabCloseConsent
): boolean {
  if (!worktreeId) {
    return false
  }
  const file = state.openFiles.find((candidate) => candidate.id === fileId)
  // A server's frames list only its own tabs, so every editor tab they draw is the server's.
  const frameDrawn =
    file?.runtimeEnvironmentId != null &&
    isServerFrameDrawnWorkspace(file.runtimeEnvironmentId, worktreeId)
  if (!file || (!file.mirroredFromRuntimeSession && !frameDrawn)) {
    return false
  }
  // Only legacy records need catalog inference; snapshots capture their authoritative runtime owner.
  const runtimeEnvironmentId =
    file.runtimeEnvironmentId === undefined
      ? // Why: closing on a guessed twin would retire the other host's tab; the local close still runs.
        runtimeEnvironmentIdUnlessTwin(state, worktreeId, 'close a mirrored editor tab on its host')
      : file.runtimeEnvironmentId
  if (!runtimeEnvironmentId?.trim()) {
    return false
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
    return false
  }
  const owner = captureWebSessionIntentOwner(runtimeEnvironmentId)
  // Record intent before dynamic import or intervening snapshots flash the old path back; RPC re-records idempotently.
  for (const tab of frameDrawn ? [] : unifiedTabs) {
    recordWebSessionCloseIntent(owner, worktreeId, toHostSessionTabId(tab.id), Date.now())
  }
  // Lazy import avoids editor-slice → session → store cyclic initialization in full-suite order.
  void import('../actions/web-runtime-session-tab-lifecycle').then(
    ({ closeWebRuntimeSessionTab }) => {
      if (!matchesWebSessionIntentOwner(owner)) {
        return
      }
      return Promise.all(
        unifiedTabs.map((tab) =>
          closeWebRuntimeSessionTab({
            worktreeId,
            tabId: tab.id,
            environmentId: runtimeEnvironmentId,
            reason: 'user',
            expectedPairingRevision: owner.pairingRevision,
            ...(options?.force ? { force: true } : {}),
            ...(options?.force || options?.pinConfirmed
              ? { pinConfirmed: options?.pinConfirmed === true }
              : {})
          })
        )
      )
    }
  )
  return true
}
