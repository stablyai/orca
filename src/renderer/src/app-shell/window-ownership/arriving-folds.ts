import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBotFolders, saveFolders } from '@/components/bots/folders/bot-folder-storage'
import { botSidebarEntryKey } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useAppStore } from '@/store'
import {
  BOT_FOLDER_FOLD_PREFIX,
  botFolderFoldKey
} from '../../../../shared/bots/folders/bot-folder-mirror'
import {
  getLineageGroupKey,
  isWholeListGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '../../../../shared/ui-chrome/bot-fold-carryover'
import { movedWorkspaces } from '../../../../shared/window-ownership/window-ownership-snapshot-reader'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WindowFolds,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import { getFolderWorkspaceHostId } from '../../../../shared/sidebar-list/hosts/folder-workspace-host-id'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getWorktreeIdFromHostIdentity } from '../../../../shared/worktree/host-qualified-identity'

const botClaimsOf = ({ claims }: WindowClaims) =>
  claims.flatMap((claim) => (claim.kind === 'bot' ? [claim] : []))

/** What this window holds under each heading, however grouped. */
function heldByHeading() {
  const held = new Map<string, string[]>()
  const add = (key: string, workspace: string): void => {
    held.set(key, held.get(key) ?? [])
    held.get(key)?.push(workspace)
  }
  const above: { key: string; depth: number }[] = []
  for (const row of computeUnmountedSidebarRows(new Set(), true)) {
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      while ((above.at(-1)?.depth ?? -1) >= depth) {
        above.pop()
      }
      above.push({ key: row.collapseKey ?? row.key, depth })
    } else if (row.type === 'item' || row.type === 'folder-workspace') {
      const workspace =
        row.type === 'item'
          ? workspaceIdentityOf(
              getWorktreeExecutionHostId(row.worktree, row.repo, LOCAL_EXECUTION_HOST_ID),
              row.worktree.id
            )
          : workspaceIdentityOf(
              getFolderWorkspaceHostId(
                row.folderWorkspace,
                row.projectGroup,
                LOCAL_EXECUTION_HOST_ID
              ),
              folderWorkspaceKey(row.folderWorkspace.id)
            )
      above.forEach(({ key }) => add(key, workspace))
    }
  }
  const { claims, ownerByWorkspace } = getWindowOwnershipSnapshot()
  // A new window learns of its bots from the move before their list has loaded.
  const homes = [
    ...[...readBots(), ...readBotGroups()].map(({ hostId, id, folderWorkspaceId }) => ({
      key: botSidebarEntryKey({ hostId, id }),
      home: workspaceIdentityOf(hostId, folderWorkspaceKey(folderWorkspaceId))
    })),
    ...claims.flatMap(botClaimsOf).map(({ hostId, botId, homeWorkspaceKey }) => ({
      key: botSidebarEntryKey({ hostId, id: botId }),
      home: workspaceIdentityOf(hostId, homeWorkspaceKey)
    }))
  ]
  const folders = readBotFolders()
  for (const { key, home } of homes) {
    const folder = folders.find(({ keys }) => keys.includes(key))
    if (folder && (ownerByWorkspace[home] ?? MAIN_WINDOW_KEY) === currentWindowKey()) {
      add(botFolderFoldKey(folder.id), home)
    }
  }
  return { held, folders }
}

/** What moves here arrives folded as it was where it left; a heading this window already has keeps its state. */
export function applyOwnershipSnapshot(next: WindowOwnershipSnapshot): void {
  const previous = getWindowOwnershipSnapshot()
  const { foldsByWindow = {} } = next
  const leftFrom = new Map(
    hasWindowOwnershipSnapshotHydrated()
      ? movedWorkspaces(previous.ownerByWorkspace, next.ownerByWorkspace)
          .filter(({ from, to }) => to === currentWindowKey() && foldsByWindow[from])
          .map(({ workspace, from }) => [workspace, from])
      : []
  )
  setWindowOwnershipSnapshot(next, { hydrated: true })
  if (leftFrom.size === 0) {
    return
  }

  const { held, folders } = heldByHeading()
  const arrived = new Map(
    [...held].filter(
      ([key, homes]) => !isWholeListGroupKey(key) && homes.every((ws) => leftFrom.has(ws))
    )
  )
  for (const workspace of leftFrom.keys()) {
    arrived.set(getLineageGroupKey(workspace), [workspace])
    arrived.set(getLineageGroupKey(getWorktreeIdFromHostIdentity(workspace)), [workspace])
  }
  const folded = new Set(
    Object.entries(foldsByWindow).flatMap(([window, { collapsedGroups }]) =>
      collapsedGroups.filter((key) => arrived.get(key)?.some((ws) => leftFrom.get(ws) === window))
    )
  )
  // Main's shared layout can already include an avatar reveal missing from the native snapshot.
  for (const folder of folders) {
    const key = botFolderFoldKey(folder.id)
    if (!arrived.get(key)?.every((ws) => leftFrom.get(ws) === MAIN_WINDOW_KEY)) {
      continue
    }
    if (folder.folded) {
      folded.add(key)
    } else {
      folded.delete(key)
    }
  }
  const chatFoldsOf = (
    folds: WindowFolds['botChatFolds'],
    isLeft: (from: string | undefined) => boolean
  ) =>
    pickBotChatFoldsForClaims(
      folds,
      [...previous.claims, ...next.claims]
        .flatMap(botClaimsOf)
        .filter(({ hostId, homeWorkspaceKey }) =>
          isLeft(leftFrom.get(workspaceIdentityOf(hostId, homeWorkspaceKey)))
        )
    )
  const state = useAppStore.getState()
  const stale = chatFoldsOf(state.botChatFolds, (from) => from !== undefined)
  const collapsedGroups = new Set([
    ...[...state.collapsedGroups].filter((key) => !arrived.has(key)),
    ...[...folded].filter((key) => !isMainWindow() || !key.startsWith(BOT_FOLDER_FOLD_PREFIX))
  ])
  const botChatFolds = Object.assign(
    Object.fromEntries(Object.entries(state.botChatFolds).filter(([key]) => !(key in stale))),
    ...Object.entries(foldsByWindow).map(([window, folds]) =>
      chatFoldsOf(folds.botChatFolds, (from) => from === window)
    )
  )
  useAppStore.setState({ collapsedGroups, botChatFolds })
  void window.api.ui
    .set({ collapsedGroups: [...collapsedGroups], botChatFolds })
    .catch(console.error)
  if (isMainWindow()) {
    void saveFolders((layout) => {
      const folders = layout.folders.map((folder) => {
        const key = botFolderFoldKey(folder.id)
        return arrived.has(key) && folded.has(key) !== folder.folded
          ? { ...folder, folded: !folder.folded }
          : folder
      })
      return folders.some((folder, at) => folder !== layout.folders[at])
        ? { ...layout, folders }
        : layout
    })
  }
}
