import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBotFolders, saveFolders } from '@/components/bots/bot-folder-storage'
import { botSidebarEntryKey } from '@/components/bots/bot-sidebar-entry-keys'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useAppStore } from '@/store'
import { BOT_FOLDER_FOLD_PREFIX, botFolderFoldKey } from '../../../../shared/bots/bot-folder-mirror'
import {
  getLineageGroupKey,
  isWholeListGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '../../../../shared/ui-chrome/bot-fold-carryover'
import { movedWorkspaces } from '../../../../shared/window-ownership/window-ownership-snapshot-reader'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowOwnershipSnapshot
} from '../../../../shared/window-ownership/window-claims'
import {
  getWorktreeIdFromHostIdentity,
  parseWorktreeHostIdentity
} from '../../../../shared/worktree/host-qualified-identity'

/** The headings above what this window holds now, however grouped; an emptied one is not held. */
function headingsHeld(): Set<string> {
  const { claims } = getWindowOwnershipSnapshot()
  const owners = new Map(
    claims.flatMap(({ windowKey, claims: held }) =>
      held.flatMap((claim) =>
        claim.kind === 'bot'
          ? [[botSidebarEntryKey({ hostId: claim.hostId, id: claim.botId }), windowKey] as const]
          : []
      )
    )
  )
  const known = [...[...readBots(), ...readBotGroups()].map(botSidebarEntryKey), ...owners.keys()]
  const here = new Set(
    known.filter((key) => (owners.get(key) ?? MAIN_WINDOW_KEY) === currentWindowKey())
  )
  const held = new Set<string>()
  const above: { key: string; depth: number }[] = []
  for (const row of computeUnmountedSidebarRows(new Set(), true)) {
    if (row.type === 'header') {
      const depth = row.projectGroupDepth ?? 0
      while ((above.at(-1)?.depth ?? -1) >= depth) {
        above.pop()
      }
      above.push({ key: row.collapseKey ?? row.key, depth })
    } else if (row.type === 'item' || row.type === 'folder-workspace') {
      above.forEach(({ key }) => held.add(key))
    }
  }
  return new Set([
    ...held,
    ...readBotFolders()
      .filter(({ keys }) => keys.some((key) => here.has(key)))
      .map(({ id }) => botFolderFoldKey(id))
  ])
}

/** What moves here arrives folded as it was; a heading this window already has keeps its state. */
export function applyOwnershipSnapshot(next: WindowOwnershipSnapshot): void {
  const previous = getWindowOwnershipSnapshot()
  const arrived = hasWindowOwnershipSnapshotHydrated()
    ? movedWorkspaces(previous.ownerByWorkspace, next.ownerByWorkspace).filter(
        ({ to }) => to === currentWindowKey()
      )
    : []
  const sources = [...new Set(arrived.map(({ from }) => from))].flatMap(
    (from) => next.foldsByWindow?.[from] ?? []
  )
  if (sources.length === 0) {
    setWindowOwnershipSnapshot(next, { hydrated: true })
    return
  }
  const before = headingsHeld()
  setWindowOwnershipSnapshot(next, { hydrated: true })

  const keys = new Set(
    [...headingsHeld()].filter((key) => !before.has(key) && !isWholeListGroupKey(key))
  )
  for (const { workspace } of arrived) {
    const identity = parseWorktreeHostIdentity(workspace)
    keys.add(getLineageGroupKey(workspace))
    if (identity) {
      keys.add(getLineageGroupKey(getWorktreeIdFromHostIdentity(identity)))
    }
  }
  const folded = new Set(
    sources.flatMap(({ collapsedGroups }) => collapsedGroups).filter((key) => keys.has(key))
  )
  const here = new Set(arrived.map(({ workspace }) => workspace))
  const bots = [...previous.claims, ...next.claims]
    .flatMap(({ claims }) => claims)
    .filter(
      (claim) =>
        claim.kind === 'bot' && here.has(workspaceIdentityOf(claim.hostId, claim.homeWorkspaceKey))
    )
  const state = useAppStore.getState()
  const stale = pickBotChatFoldsForClaims(state.botChatFolds, bots)
  const collapsedGroups = new Set([
    ...[...state.collapsedGroups].filter((key) => !keys.has(key)),
    ...[...folded].filter((key) => !isMainWindow() || !key.startsWith(BOT_FOLDER_FOLD_PREFIX))
  ])
  const botChatFolds = Object.fromEntries([
    ...Object.entries(state.botChatFolds).filter(([key]) => !(key in stale)),
    ...sources.flatMap((folds) =>
      Object.entries(pickBotChatFoldsForClaims(folds.botChatFolds, bots))
    )
  ])
  useAppStore.setState({ collapsedGroups, botChatFolds })
  void window.api.ui
    .set({ collapsedGroups: [...collapsedGroups], botChatFolds })
    .catch(console.error)
  if (isMainWindow()) {
    void saveFolders((layout) => {
      const folders = layout.folders.map((folder) => {
        const key = botFolderFoldKey(folder.id)
        return keys.has(key) && folded.has(key) !== folder.folded
          ? { ...folder, folded: !folder.folded }
          : folder
      })
      return folders.some((folder, at) => folder !== layout.folders[at])
        ? { ...layout, folders }
        : layout
    })
  }
}
