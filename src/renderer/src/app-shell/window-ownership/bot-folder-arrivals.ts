import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBotFolders } from '@/components/bots/folders/bot-folder-storage'
import type { BotFolder } from '@/components/bots/folders/bot-sidebar-folders'
import {
  botFolderMembers,
  deferBotFolderOrigins,
  followBotFolderHandoff,
  readBotFolderHandoff,
  receivingBotFolderOrigins,
  retainReceivingBotFolds,
  stopReceivingBotFolds,
  unchangedBotBranch
} from '@/components/bots/folders/bot-folder-handoff'
import { botSidebarEntryKey } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { BOT_FOLDER_FOLD_PREFIX, botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WindowClaims,
  type WindowFolds,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

export const botClaimsOf = ({ claims }: WindowClaims) =>
  claims.flatMap((claim) => (claim.kind === 'bot' ? [claim] : []))

export function heldByBotFolder(folders: readonly BotFolder[]): Map<string, string[]> {
  const held = new Map<string, string[]>()
  const { claims, ownerByWorkspace } = getWindowOwnershipSnapshot()
  const here = currentWindowKey()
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
  const { byKey } = indexBotFolders(folders)
  for (const { key, home } of homes) {
    if ((ownerByWorkspace[home] ?? MAIN_WINDOW_KEY) !== here) {
      continue
    }
    for (const folder of botFolderPath(byKey, key)) {
      const heading = botFolderFoldKey(folder.id)
      const workspaces = held.get(heading)
      if (workspaces) {
        workspaces.push(home)
      } else {
        held.set(heading, [home])
      }
    }
  }
  return held
}

export function departureGroups(
  from: string,
  folds: WindowFolds,
  folders: readonly BotFolder[]
): string[] {
  if (from !== MAIN_WINDOW_KEY) {
    const groups = new Set(folds.collapsedGroups)
    for (const [id, transfer] of folds.botFolderOrigins ?? []) {
      const folder = folders.find((item) => item.id === id)
      if (folder) {
        const key = botFolderFoldKey(id)
        if (readBotFolderHandoff(transfer, folders).get(id) ?? folder.folded) {
          groups.add(key)
        } else {
          groups.delete(key)
        }
      }
    }
    return [...groups]
  }
  // Main's native mirror can lag a committed layout write. Only unsaved choices need to travel.
  const pending = readBotFolderHandoff(folds.botFolderHandoffId, folders)
  return [
    ...folds.collapsedGroups.filter((key) => !key.startsWith(BOT_FOLDER_FOLD_PREFIX)),
    ...folders.flatMap(({ id, folded }) =>
      (pending.get(id) ?? folded) ? [botFolderFoldKey(id)] : []
    )
  ]
}

export function followMainDeparture(
  foldsByWindow: NonNullable<WindowOwnershipSnapshot['foldsByWindow']>,
  folders: readonly BotFolder[],
  held: ReadonlyMap<string, readonly string[]>,
  leftFrom: ReadonlyMap<string, string>
): void {
  const originOf = (id: string, ws: string): string | undefined => {
    const from = leftFrom.get(ws)!
    const source = foldsByWindow[from]
    return from === MAIN_WINDOW_KEY
      ? source?.botFolderHandoffId
      : source?.botFolderOrigins?.find(([folder]) => folder === id)?.[1]
  }
  // A later arrival shares a visible preview's rollback, never a delayed first choice.
  const groups = useAppStore.getState().collapsedGroups
  retainReceivingBotFolds((id, transfer, displayed) => {
    const key = botFolderFoldKey(id)
    return displayed !== undefined
      ? groups.has(key) === displayed
      : !held.get(key)?.some((ws) => leftFrom.has(ws) && originOf(id, ws) !== transfer)
  })
  const origins: [string, string][] = []
  for (const { id } of folders) {
    const workspaces = held.get(botFolderFoldKey(id))
    if (!workspaces?.every((ws) => leftFrom.has(ws))) {
      continue
    }
    const sources = new Set(workspaces.map((ws) => originOf(id, ws)))
    const [origin] = sources
    if (origin && sources.size === 1) {
      origins.push([id, origin])
    }
  }
  followBotFolderOrigins(origins, folders, foldsByWindow[MAIN_WINDOW_KEY])
}

type BotFolderOrigins = NonNullable<WindowFolds['botFolderOrigins']>

/** Chrome and workspace ownership can hydrate in either order. */
export function restoreBotFolderOrigins(origins: BotFolderOrigins): void {
  if (!origins.length || isMainWindow()) {
    return
  }
  if (!hasWindowOwnershipSnapshotHydrated()) {
    deferBotFolderOrigins(origins)
    return
  }
  const folders = readBotFolders()
  const held = heldByBotFolder(folders)
  const active = origins.filter(([id]) => held.has(botFolderFoldKey(id)))
  const { collapsedGroups, botChatFolds } = useAppStore.getState()
  const groups = new Set(
    departureGroups(
      currentWindowKey(),
      {
        collapsedGroups: [...collapsedGroups],
        botChatFolds,
        botFolderOrigins: active
      },
      folders
    )
  )
  followBotFolderOrigins(active, folders)
  const following = receivingBotFolderOrigins()
  if (
    following.length !== origins.length ||
    groups.size !== collapsedGroups.size ||
    [...groups].some((key) => !collapsedGroups.has(key))
  ) {
    appStoreActions.setCollapsedGroups(groups, following)
  }
}

// A native preview can outlive its writer. Only a matching change to the saved layout confirms it.
function nativeConfirmation(
  main: WindowFolds | undefined,
  folders: readonly BotFolder[],
  displayed: ReadonlyMap<string, boolean>
): (() => Set<string>) | undefined {
  if (!main?.pendingBotFolderFolds?.length) {
    return undefined
  }
  const targets = new Map(main.pendingBotFolderFolds)
  for (const { id, folded } of folders) {
    if (displayed.has(id) || targets.get(id) === folded) {
      targets.delete(id)
    }
  }
  return targets.size
    ? () =>
        new Set(
          readBotFolders().flatMap(({ id, folded }) => (targets.get(id) === folded ? [id] : []))
        )
    : undefined
}

function followBotFolderOrigins(
  origins: BotFolderOrigins,
  folders: readonly BotFolder[],
  main?: WindowFolds
): void {
  if (!origins.length) {
    return
  }
  const members = botFolderMembers(folders)
  const original = indexBotFolders(folders).byKey
  for (const [transfer, entries] of Map.groupBy(origins, ([, source]) => source)) {
    const ids = new Set(entries.map(([id]) => id))
    const displayed = readBotFolderHandoff(transfer, folders)
    followBotFolderHandoff(
      transfer,
      ids,
      (active, settled) => {
        const current = readBotFolders()
        const held = heldByBotFolder(current)
        const unchanged = unchangedBotBranch(current)
        const { byKey } = indexBotFolders(current)
        const pending = readBotFolderHandoff(transfer, current)
        const groups = new Set(useAppStore.getState().collapsedGroups)
        let changed = false
        for (const id of active) {
          const key = botFolderFoldKey(id)
          const path = botFolderPath(original, botFolderKey(id))
          const now = botFolderPath(byKey, botFolderKey(id))
          const folder = current.find((item) => item.id === id)
          if (
            !folder ||
            !unchanged(id, members) ||
            !held.has(key) ||
            (displayed.has(id) && groups.has(key) !== displayed.get(id)) ||
            path.length !== now.length ||
            path.some((parent, i) => parent.id !== now[i]?.id)
          ) {
            stopReceivingBotFolds(id)
            changed = true
            continue
          }
          const target = pending.get(id) ?? folder.folded
          if (pending.has(id)) {
            displayed.set(id, target)
          }
          if (groups.has(key) !== target) {
            changed = true
            if (target) {
              groups.add(key)
            } else {
              groups.delete(key)
            }
          }
        }
        if (changed || settled) {
          appStoreActions.setCollapsedGroups(groups, receivingBotFolderOrigins())
        }
      },
      displayed,
      transfer === main?.botFolderHandoffId
        ? nativeConfirmation(main, folders, displayed)
        : undefined
    )
  }
}
