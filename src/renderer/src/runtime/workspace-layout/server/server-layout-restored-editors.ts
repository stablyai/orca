// Window files a server's frames would redraw under the server's own id, dropping their drafts (L310):
// restored with no owner, or opened on the host's SSH route before it moved to this server.

import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import { hasOpenFileExecutionHostEvidence } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import {
  findRuntimeWorkspaceFileRoute,
  type RuntimeWorkspaceFileRoute
} from '@/lib/files/access/runtime-workspace-file-route'
import { getManagedOrcadSshTargetId } from '../../../../../shared/execution-host/managed-orcad-execution-host'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/** `route` is null until the server's workspace route is known. */
export type RestoredEditorReown = { file: OpenFile; route: RuntimeWorkspaceFileRoute | null }

/** Opened on the SSH host this server was converted from, before the conversion. */
function openedOnConvertedSshHost(file: OpenFile, sshTargetId: string | null): boolean {
  if (!sshTargetId || file.runtimeEnvironmentId?.trim() || file.externalSshTargetId) {
    return false
  }
  const host = parseExecutionHostId(file.operationProvenance?.generation.route.executionHostId)
  return host?.kind === 'ssh' && host.targetId === sshTargetId
}

/** The workspace's edit-mode files the editor would re-own to this server on load. */
export function restoredEditorReowns(
  state: AppState,
  key: string,
  environmentId: string
): RestoredEditorReown[] {
  const environment = state.runtimeEnvironments.find((entry) => entry.id === environmentId)
  const sshTargetId = environment ? getManagedOrcadSshTargetId(environment) : null
  return state.openFiles.flatMap((file) => {
    if (
      file.worktreeId !== key ||
      file.mode !== 'edit' ||
      isClientLocalReadOnlyTab(file) ||
      (hasOpenFileExecutionHostEvidence(file) && !openedOnConvertedSshHost(file, sshTargetId))
    ) {
      return []
    }
    const route = findRuntimeWorkspaceFileRoute(state, environmentId, file.filePath)
    return [{ file, route: route?.worktreeId === key ? route : null }]
  })
}
