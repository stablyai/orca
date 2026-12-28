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
  botFolderOrigin,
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
    for (const [id, transfer, candidate] of folds.botFolderOrigins ?? []) {
      const folder = folders.find((item) => item.id === id)
      if (folder) {
        const key = botFolderFoldKey(id)
        const choice = readBotFolderHandoff(transfer, folders).get(id)
        if (matchingChoice(choice, candidate) ?? folder.folded) {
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
  const candidates = new Map(folds.pendingBotFolderFolds)
  return [
    ...folds.collapsedGroups.filter((key) => !key.startsWith(BOT_FOLDER_FOLD_PREFIX)),
    ...folders.flatMap(({ id, folded }) =>
      (matchingChoice(pending.get(id), candidates.get(id)) ?? folded) ? [botFolderFoldKey(id)] : []
    )
  ]
}

function matchingChoice(choice: boolean | undefined, candidate: boolean | undefined) {
  return candidate === undefined || candidate === choice ? choice : undefined
}

export function followMainDeparture(
  foldsByWindow: NonNullable<WindowOwnershipSnapshot['foldsByWindow']>,
  folders: readonly BotFolder[],
  held: ReadonlyMap<string, readonly string[]>,
  leftFrom: ReadonlyMap<string, string>
): void {
  const originOf = (id: string, ws: string): BotFolderOrigins[number] | undefined => {
    const from = leftFrom.get(ws)!
    const source = foldsByWindow[from]
    if (from !== MAIN_WINDOW_KEY) {
      return source?.botFolderOrigins?.find(([folder]) => folder === id)
    }
    const transfer = source?.botFolderHandoffId
    const candidate = source?.pendingBotFolderFolds?.find(([folder]) => folder === id)?.[1]
    return transfer ? botFolderOrigin(id, transfer, candidate) : undefined
  }
  // A later arrival shares a visible preview's rollback, never a delayed first choice.
  const groups = useAppStore.getState().collapsedGroups
  retainReceivingBotFolds((id, transfer, displayed) => {
    const key = botFolderFoldKey(id)
    return displayed !== undefined
      ? groups.has(key) === displayed
      : !held.get(key)?.some((ws) => leftFrom.has(ws) && originOf(id, ws)?.[1] !== transfer)
  })
  const origins: BotFolderOrigins[number][] = []
  for (const { id } of folders) {
    const workspaces = held.get(botFolderFoldKey(id))
    if (!workspaces?.every((ws) => leftFrom.has(ws))) {
      continue
    }
    const sources = workspaces.map((ws) => originOf(id, ws))
    const [first] = sources
    if (first && sources.every((source) => source?.[1] === first[1])) {
      origins.push(first)
    }
  }
  followBotFolderOrigins(origins, folders)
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

function followBotFolderOrigins(origins: BotFolderOrigins, folders: readonly BotFolder[]): void {
  if (!origins.length) {
    return
  }
  const members = botFolderMembers(folders)
  const original = indexBotFolders(folders).byKey
  for (const [transfer, entries] of Map.groupBy(origins, ([, source]) => source)) {
    const candidates = new Map(entries.map(([id, , target]) => [id, target]))
    const ids = new Set(candidates.keys())
    const displayed = readBotFolderHandoff(transfer, folders)
    for (const [id, target] of candidates) {
      if (target !== undefined && target !== displayed.get(id)) {
        displayed.delete(id)
      }
    }
    followBotFolderHandoff(
      transfer,
      ids,
      (active, settled, source) => {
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
          const candidate = candidates.get(id)
          const preview = matchingChoice(pending.get(id), candidate)
          const target =
            source === 'commit'
              ? (candidate ?? folder.folded)
              : source === 'reset'
                ? folder.folded
                : (preview ?? folder.folded)
          if (preview !== undefined) {
            displayed.set(id, preview)
          } else {
            displayed.delete(id)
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
      candidates
    )
  }
}
