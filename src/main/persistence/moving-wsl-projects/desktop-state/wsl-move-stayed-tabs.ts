/** The tabs of one workspace that stayed at the move, as its host takes them: no process, output or draft. */
import { editorTabShowsFile } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { filterWorkspaceSessionTabs } from '../../../../shared/workspace-session/workspace-session-tab-filter'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { normalizeWorkspaceSessionKeyToWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'
import { splitWorktreeId } from '../../../../shared/worktree/id'
import { extractSessionOwnersForTransfer } from '../../../orca-profiles/project-transfer/profile-session-owner-transfer'
import {
  rewriteOrcadMigrationSessionPaths,
  type OrcadMigrationPathRewriter
} from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import {
  isHostBoundOpenFile,
  withoutOrcadMigrationDrafts
} from '../../migrating-orcad-catalog/source/worktrees/orcad-source-draft-rename'
import { oneEntryPerOpenFile } from '../manifest-scope/wsl-move-open-file-entries'
import { withoutDesktopFocus, withoutPtyBindings } from '../terminal-state/wsl-move-session-rewrite'
import { withoutWindowsShellChoices } from './wsl-move-windows-shell-choices'

export type WslMoveStayedTabs = {
  /** Null when there is no file, browser or terminal tab to send. */
  session: WorkspaceSessionState | null
  hasTerminals: boolean
  hasChats: boolean
}

export function wslMoveStayedTabs(
  saved: WorkspaceSessionState,
  localIds: readonly string[],
  hostPath: string,
  rewriter: OrcadMigrationPathRewriter
): WslMoveStayedTabs {
  const tabsByOwner = {
    ...saved.tabsByWorktree,
    ...saved.openFilesByWorktree,
    ...saved.unifiedTabs
  }
  const isLocal = (key: string): boolean =>
    localIds.includes(normalizeWorkspaceSessionKeyToWorkspaceId(key))
  const owner = Object.keys(tabsByOwner).find((key) => isLocal(key) && tabsByOwner[key].length > 0)
  if (owner === undefined) {
    return { session: null, hasTerminals: false, hasChats: false }
  }
  const localId = normalizeWorkspaceSessionKeyToWorkspaceId(owner)
  const own = extractSessionOwnersForTransfer(saved, {
    mapOwnerKey: (key) => (key === owner ? localId : null),
    mapWorktreeId: () => localId
  })
  const files = (own.openFilesByWorktree?.[localId] ?? []).filter(
    (file) => !isHostBoundOpenFile(file)
  )
  const goesOver = ({ contentType, entityId }: Tab): boolean =>
    contentType === 'terminal' ||
    contentType === 'browser' ||
    (contentType === 'editor' && files.some((file) => editorTabShowsFile(entityId, file, localId)))
  const kept = filterWorkspaceSessionTabs(
    { ...own, openFilesByWorktree: { [localId]: files } },
    (_owner, tab) => goesOver(tab)
  )
  const hasTerminals = (kept.tabsByWorktree[localId]?.length ?? 0) > 0
  const hasTabs =
    hasTerminals ||
    files.length > 0 ||
    (kept.unifiedTabs?.[localId]?.length ?? 0) > 0 ||
    (kept.browserTabsByWorktree?.[localId]?.length ?? 0) > 0
  return {
    session: hasTabs ? onHost(kept, localId, hostPath, rewriter) : null,
    hasTerminals,
    hasChats:
      own.unifiedTabs?.[localId]?.some((tab) => tab.contentType === 'agent-session') === true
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
