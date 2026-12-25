/**
 * One folder saved under several spellings (`//wsl.localhost/…` from Git for Windows, `\\wsl$\…`,
 * a mapped drive) becomes one Linux path on the host. Before the export reads the saved state,
 * a copy of it folds those rows together, as the startup re-key does for `C:\…` and `C:/…`.
 */
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { toWindowsWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { parseWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import {
  composeWorktreeHostIdentity,
  getExecutionHostIdFromWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId, splitWorktreeId } from '../../../../shared/worktree/id'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type {
  WslMappedDrive,
  WslMoveDriveFolder
} from '../../../../shared/wsl-move/wsl-mapped-drive-paths'
import { mergeSpellingWorktreeMeta } from '../../../workspaces/catalog/worktree-spelling-meta-merge'
import { peekWorktreeMetaForHost } from '../../loading-store/worktree-metadata/worktree-identity-metadata'
import { ORCAD_MIGRATION_PATH_FIELDS } from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-fields'
import {
  type OrcadMigrationPathRewriter,
  rewriteOrcadMigrationFieldPaths,
  rewriteOrcadMigrationPathValue,
  rewriteOrcadMigrationWorktreeId
} from '../../migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import { collectSessionOwnerKeys } from '../../migrating-orcad-catalog/source/sessions/orcad-source-workspace-session-fragments'
import { migrateWorktreeIdentity } from '../../tracking-repos/worktree-identity-migration'
import { keepDestinationLineage } from '../../tracking-repos/worktree-identity-session-merge'
import { createUncToLinuxPathRewriter } from './wsl-move-path-rewriter'
import { isWslMoveWorktreeAt } from './wsl-move-unmoved-workspaces'
import { joinWslMoveWorktreeIdentities, restampLineage } from './wsl-move-worktree-identities'

type WslMoveSpellingScope = {
  distro: string
  repoIds: readonly string[]
  mappedDrives?: readonly WslMappedDrive[]
  /** Moving workspaces on a Windows drive, each in the spelling Orca shows. */
  driveFolders?: readonly WslMoveDriveFolder[]
  /** Folders whose saved rows stay on this computer. */
  unmovedPaths?: readonly string[]
}

const SESSION_FIELD = 'dormantState.workspaceSession.'
const SESSION_VALUE_FIELDS = ORCAD_MIGRATION_PATH_FIELDS.flatMap(({ at, kind }) =>
  at.startsWith(SESSION_FIELD) && !at.endsWith('{key}')
    ? [{ at: at.slice(SESSION_FIELD.length), kind }]
    : []
)

/** `state` itself when each folder has one spelling and one set of details; `folded` lists the ids
 *  its copy re-keyed, and `unfolded` still shows the conflicts a fold would hide. */
export function foldWslMoveWorktreeSpellings(
  saved: PersistedState,
  scope: WslMoveSpellingScope,
  onMappedDrive?: (letter: string) => void
): { state: PersistedState; unfolded: PersistedState; folded: string[] } {
  const driveFolders = scope.driveFolders ?? []
  const drives = [...(scope.mappedDrives ?? []), ...driveFolders]
  const toLinux = createUncToLinuxPathRewriter(scope.distro, drives, { onMappedDrive })
  const share: OrcadMigrationPathRewriter = {
    path: (value, form) => {
      const linux = form === 'relative' || form === 'url' ? value : toLinux.path(value, 'absolute')
      return linux === value ? value : toWindowsWslUncPath(linux, scope.distro)
    }
  }
  const unmoved = new Set(scope.unmovedPaths)
  // One left here must not fold into the spelling that moves, nor take its place.
  const ids = savedWorktreeIds(saved, new Set(scope.repoIds)).filter(
    (id) => !isWslMoveWorktreeAt(id, unmoved)
  )
  // The first folded in wins a conflict, so the spelling the user sees goes first.
  const shown = new Set(driveFolders.map(({ folder }) => folder))
  ids.sort((a, b) => Number(isWslMoveWorktreeAt(b, shown)) - Number(isWslMoveWorktreeAt(a, shown)))
  const shareIds = new Map(ids.map((id) => [id, rewriteOrcadMigrationWorktreeId(id, share)]))
  const unfolded = joinWslMoveWorktreeIdentities(saved, shareIds)
  if (new Set(shareIds.values()).size === ids.length) {
    return { state: unfolded, unfolded, folded: [] }
  }
  const copy = copyForFold(unfolded)
  const folded: string[] = []
  for (const [id, shareId] of shareIds) {
    if (id !== shareId) {
      foldWorktreeId(copy, id, shareId, (session) =>
        // The first fold respells the whole session.
        folded.length === 0
          ? withOneTabPerChat(respelledSession(session, share), shareIds)
          : session
      )
      folded.push(id)
    }
  }
  return { state: copy, unfolded, folded }
}

function foldWorktreeId(
  state: PersistedState,
  id: string,
  shareId: string,
  respell: (session: WorkspaceSessionState) => WorkspaceSessionState
): void {
  const other = takeMeta(state, id)
  const meta = mergeSpellingWorktreeMeta(takeMeta(state, shareId), other)
  if (other?.instanceId && meta?.instanceId) {
    restampLineage(state, id, other.instanceId, meta.instanceId)
  }
  keepDestinationLineage(state, id, shareId)
  migrateWorktreeIdentity(state, id, shareId, true, LOCAL_EXECUTION_HOST_ID, respell)
  if (meta) {
    state.worktreeMeta[shareId] = {
      ...meta,
      priorWorktreeIds: [...new Set([...(meta.priorWorktreeIds ?? []), id])]
    }
  }
}

/** The row readers see, removed from both of its stores so one merged row replaces it. */
function takeMeta(state: PersistedState, id: string): WorktreeMeta | undefined {
  const meta = peekWorktreeMetaForHost({ state }, id, LOCAL_EXECUTION_HOST_ID)
  delete state.worktreeIdentityAliases?.[composeWorktreeHostIdentity(LOCAL_EXECUTION_HOST_ID, id)]
  if (meta && state.worktreeMeta[id]) {
    delete state.worktreeMeta[id]
  }
  return meta
}

/** Every path inside the session's rows in the share's spelling; the record keys are folded after. */
function respelledSession(
  saved: WorkspaceSessionState,
  share: OrcadMigrationPathRewriter
): WorkspaceSessionState {
  const session = structuredClone(saved)
  rewriteOrcadMigrationFieldPaths(session, SESSION_VALUE_FIELDS, share)
  const visible = session.markdownFrontmatterVisible
  if (visible) {
    session.markdownFrontmatterVisible = {}
    for (const [fileId, shown] of Object.entries(visible)) {
      const key = rewriteOrcadMigrationPathValue(fileId, 'editor-file-id', share)
      // Visible is the default, so a hidden mark under either spelling stands.
      session.markdownFrontmatterVisible[key] =
        shown && session.markdownFrontmatterVisible[key] !== false
    }
  }
  return session
}

/** The window can name a chat's second tab differently, so the merge would keep both: name it alike. */
function withOneTabPerChat(
  session: WorkspaceSessionState,
  shareIds: ReadonlyMap<string, string>
): WorkspaceSessionState {
  const keptIds = new Map<string, string>()
  // The share's rows are the ones the merge keeps, so they name the tab.
  const shareFirst = [...new Set([...shareIds.values(), ...shareIds.keys()])]
  for (const id of shareFirst) {
    const renamed = new Map<string, string>()
    const named: [string, string][] = []
    for (const tab of session.unifiedTabs?.[id] ?? []) {
      if (tab.contentType !== 'agent-session') {
        continue
      }
      const chat = JSON.stringify([shareIds.get(id) ?? id, tab.entityId])
      const kept = keptIds.get(chat)
      if (kept === undefined) {
        named.push([chat, tab.id])
      } else {
        renamed.set(tab.id, kept)
        tab.id = kept
      }
    }
    // Two tabs of one chat under a single spelling are the user's; only another spelling's fold in.
    for (const [chat, tabId] of named) {
      if (!keptIds.has(chat)) {
        keptIds.set(chat, tabId)
      }
    }
    if (renamed.size > 0) {
      renameTabReferences(session, id, (tabId) => renamed.get(tabId) ?? tabId)
    }
  }
  return session
}

function renameTabReferences(
  session: WorkspaceSessionState,
  worktreeId: string,
  rename: (tabId: string) => string
): void {
  for (const group of session.tabGroups?.[worktreeId] ?? []) {
    group.tabOrder = [...new Set(group.tabOrder.map(rename))]
    group.activeTabId = group.activeTabId && rename(group.activeTabId)
    if (group.recentTabIds) {
      group.recentTabIds = [...new Set(group.recentTabIds.map(rename))]
    }
  }
  const activeTabs = session.activeTabIdByWorktree
  const active = activeTabs?.[worktreeId]
  if (activeTabs && active) {
    activeTabs[worktreeId] = rename(active)
  }
}

/** Only what the fold edits in place is copied; sessions are replaced, never edited. */
function copyForFold(state: PersistedState): PersistedState {
  return {
    ...state,
    worktreeMeta: { ...state.worktreeMeta },
    worktreeIdentityAliases: { ...state.worktreeIdentityAliases },
    worktreeLineageById: structuredClone(state.worktreeLineageById),
    workspaceLineageByChildKey: structuredClone(state.workspaceLineageByChildKey),
    crossStoreLineageByChildKey: structuredClone(state.crossStoreLineageByChildKey),
    mobileClientTabSelectionsByDeviceId: structuredClone(state.mobileClientTabSelectionsByDeviceId),
    ui: structuredClone(state.ui)
  }
}

/** Every local worktree id of the moving projects that some saved record is kept under. */
function savedWorktreeIds(state: PersistedState, repoIds: ReadonlySet<string>): string[] {
  const keys = [
    ...collectSessionOwnerKeys(state.workspaceSession),
    ...Object.keys(state.worktreeMeta),
    ...Object.keys(state.worktreeIdentityAliases ?? {}).flatMap((alias) =>
      getExecutionHostIdFromWorktreeHostIdentity(alias) === LOCAL_EXECUTION_HOST_ID
        ? [getWorktreeIdFromHostIdentity(alias)]
        : []
    ),
    ...Object.keys(state.worktreeLineageById),
    ...Object.keys(state.workspaceLineageByChildKey),
    ...Object.keys(state.crossStoreLineageByChildKey ?? {}),
    ...Object.values(state.mobileClientTabSelectionsByDeviceId ?? {}).flatMap(Object.keys),
    ...Object.keys(state.ui.showDotfilesByWorktree ?? {})
  ]
  const ids = new Set<string>()
  for (const key of keys) {
    const workspace = parseWorkspaceKey(key)
    const id = workspace?.type === 'worktree' ? workspace.worktreeId : key
    if (splitWorktreeId(id) && repoIds.has(getRepoIdFromWorktreeId(id))) {
      ids.add(id)
    }
  }
  return [...ids].sort()
}
