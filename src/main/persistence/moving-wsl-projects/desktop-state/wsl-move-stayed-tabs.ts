/** The tabs of one workspace that stayed at the move, as its host takes them: no process, output or draft. */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { editorTabShowsFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import {
  rewriteOrcadMigrationSessionPaths,
  type OrcadMigrationPathRewriter
} from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { OrcadMigrationLocalWslSourceScope } from '../../migrating-orcad-catalog/source/catalog/orcad-source-scope'
import { withoutLeftBehindSessionRows } from '../../migrating-orcad-catalog/source/sessions/orcad-source-left-behind-session-rows'
import { withoutOrcadMigrationDrafts } from '../../migrating-orcad-catalog/source/worktrees/orcad-source-draft-rename'
import { oneEntryPerOpenFile } from '../manifest-scope/wsl-move-open-file-entries'
import { withoutDesktopFocus, withoutPtyBindings } from '../terminal-state/wsl-move-session-rewrite'
import { withoutWindowsShellChoices } from './wsl-move-windows-shell-choices'

export type WslMoveStayedTabs = {
  /** Null when there is no file, browser or terminal tab to send. */
  session: WorkspaceSessionState | null
  hasTerminals: boolean
  hasChats: boolean
  /** Some belong to another host or a browser login of this computer, as a move leaves them too. */
  leavesSome: boolean
}

const listsOf = (session: WorkspaceSessionState) => [
  session.tabsByWorktree,
  session.openFilesByWorktree,
  session.browserTabsByWorktree,
  session.unifiedTabs
]
const countOf = (session: WorkspaceSessionState, key: string): number =>
  listsOf(session).reduce((sum, byOwner) => sum + (byOwner?.[key]?.length ?? 0), 0)

/** Only the project of `localId`, whose rows here are this computer's whoever else has the id. */
const projectScope = (localId: string): OrcadMigrationLocalWslSourceScope => ({
  kind: 'local-wsl',
  targetId: null,
  targetGeneration: null,
  hostId: LOCAL_EXECUTION_HOST_ID,
  repoIds: new Set([getRepoIdFromWorktreeId(localId)]),
  folderWorkspaceKeys: new Set(),
  sharedRepoIds: new Set()
})

export function wslMoveStayedTabs(
  saved: WorkspaceSessionState,
  localIds: readonly string[],
  hostPath: string,
  rewriter: OrcadMigrationPathRewriter
): WslMoveStayedTabs {
  const owner = listsOf(saved)
    .flatMap((byOwner) => Object.keys(byOwner ?? {}))
    .find(
      (key) =>
        localIds.includes(normalizeWorkspaceSessionKeyToWorkspaceId(key)) && countOf(saved, key) > 0
    )
  if (owner === undefined) {
    return { session: null, hasTerminals: false, hasChats: false, leavesSome: false }
  }
  const localId = normalizeWorkspaceSessionKeyToWorkspaceId(owner)
  const movable = withoutLeftBehindSessionRows(saved, projectScope(localId), true, {
    leaveDrafts: true
  })
  const own = extractSessionOwnersForTransfer(movable, {
    mapOwnerKey: (key) => (key === owner ? localId : null),
    mapWorktreeId: () => localId
  })
  const files = own.openFilesByWorktree?.[localId] ?? []
  const goesOver = ({ contentType, entityId }: Tab): boolean =>
    contentType === 'terminal' ||
    contentType === 'browser' ||
    (contentType === 'editor' && files.some((file) => editorTabShowsFile(entityId, file, localId)))
  const kept = filterWorkspaceSessionTabs(own, (_owner, tab) => goesOver(tab))
  return {
    session: countOf(kept, localId) > 0 ? onHost(kept, localId, hostPath, rewriter) : null,
    hasTerminals:
      (kept.tabsByWorktree[localId]?.length ?? 0) > 0 ||
      kept.unifiedTabs?.[localId]?.some((tab) => tab.contentType === 'terminal') === true,
    hasChats:
      own.unifiedTabs?.[localId]?.some((tab) => tab.contentType === 'agent-session') === true,
    leavesSome: countOf(movable, owner) < countOf(saved, owner)
  }
}

function onHost(
  session: WorkspaceSessionState,
  localId: string,
  hostPath: string,
  rewriter: OrcadMigrationPathRewriter
): WorkspaceSessionState {
  const {
    activeWorktreeIdsOnShutdown: _shutdown,
    localOnlyScrollbackByTabId: _scrollback,
    terminalSurfaceTombstonesByPaneKey: _closedPanes,
    lastVisitedAtByWorktreeId: _visits,
    ...rest
  } = withoutOrcadMigrationDrafts(
    withoutDesktopFocus(withoutWindowsShellChoices(withoutPtyBindings(session)))
  )
  const terminalLayoutsByTabId = Object.fromEntries(
    Object.entries(rest.terminalLayoutsByTabId).map(([tabId, layout]) => {
      const { buffersByLeafId: _buffers, scrollbackRefsByLeafId: _refs, ...plain } = layout
      return [tabId, plain]
    })
  )
  const localPath = splitWorktreeId(localId)?.worktreePath
  // The host may spell the folder in other letter case; its own spelling is the workspace's id.
  const moved = rewriteOrcadMigrationSessionPaths(
    { ...rest, terminalLayoutsByTabId },
    {
      path: (value, form) =>
        form === 'absolute' && value === localPath ? hostPath : rewriter.path(value, form)
    }
  )
  return {
    ...moved,
    openFilesByWorktree: Object.fromEntries(
      Object.entries(moved.openFilesByWorktree ?? {}).map(([owner, files]) => [
        owner,
        oneEntryPerOpenFile(files)
      ])
    )
  }
}
