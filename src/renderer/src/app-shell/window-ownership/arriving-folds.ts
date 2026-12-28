import { readBots } from '@/lib/bot-catalog-snapshot'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  cancelPendingBotFolderToggle,
  mirrorArrivingBotFolds,
  pendingBotFolderReveal,
  readBotFolderFoldRevision,
  readBotFolders,
  saveFolders
} from '@/components/bots/folders/bot-folder-storage'
import type { BotFolder } from '@/components/bots/folders/bot-sidebar-folders'
import {
  botFolderMembers,
  followBotFolderHandoff,
  readBotFolderHandoff,
  receivingBotFolderOrigins,
  releaseBotFolderDepartures,
  retainReceivingBotFolds,
  snapshotBotFolderHandoff,
  stopReceivingBotFolds,
  unchangedBotBranch
} from '@/components/bots/folders/bot-folder-handoff'
import { botSidebarEntryKey } from '@/components/bots/hosts/bot-sidebar-entry-keys'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { BOT_FOLDER_FOLD_PREFIX, botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { botFolderKey, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-path'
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

function heldByBotFolder(folders: readonly BotFolder[]): Map<string, string[]> {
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

type ArrivingBotFold = {
  foldedBefore: boolean
  members: ReturnType<typeof botFolderMembers>
  folded: boolean
  together: ReadonlySet<string>
  held: Set<string>
  revision: number
}
const pendingBotFolds = new Map<string, ArrivingBotFold>()
const waitingForReveal = new WeakSet<Promise<void>>()
let savingBotFolds = false
let botFoldSaveRequested = false

function rememberBotFoldArrivals(
  leftFrom: ReadonlyMap<string, string>,
  foldsByWindow: NonNullable<WindowOwnershipSnapshot['foldsByWindow']>,
  folders: readonly BotFolder[],
  held: ReadonlyMap<string, readonly string[]>
): void {
  const members = botFolderMembers(folders)
  for (const { id, folded: foldedBefore } of folders) {
    const key = botFolderFoldKey(id)
    const workspaces = held.get(key)
    if (!workspaces) {
      continue
    }
    const arrivals = workspaces.filter((workspace) => leftFrom.has(workspace))
    if (!arrivals.length) {
      continue
    }
    if (arrivals.length !== workspaces.length) {
      const pending = pendingBotFolds.get(id)
      if (pending) {
        // A member of the original group returning starts a different ownership interval.
        if (arrivals.some((ws) => pending.together.has(ws))) {
          pendingBotFolds.delete(id)
        } else {
          arrivals.forEach((ws) => pending.held.add(ws))
        }
      }
      continue
    }
    const sources = arrivals.map((ws) => foldsByWindow[leftFrom.get(ws)!]!)
    // A relayed main-window click already has a writer. It must succeed or fail on its own.
    if (sources.some((source) => source.botFolderOrigins?.some(([folder]) => folder === id))) {
      continue
    }
    cancelPendingBotFolderToggle(id)
    pendingBotFolds.set(id, {
      foldedBefore,
      members,
      folded: sources.some((source) => source.collapsedGroups.includes(key)),
      together: new Set(workspaces),
      held: new Set(workspaces),
      revision: readBotFolderFoldRevision(id)
    })
  }
}

function inheritedBotFolds(folders: readonly BotFolder[]): Map<string, boolean> {
  const held = heldByBotFolder(folders)
  const unchanged = unchangedBotBranch(folders)
  const inherited = new Map<string, boolean>()
  for (const { id, folded } of folders) {
    const pending = pendingBotFolds.get(id)
    if (
      pending &&
      pending.foldedBefore === folded &&
      pending.revision === readBotFolderFoldRevision(id) &&
      unchanged(id, pending.members) &&
      held.get(botFolderFoldKey(id))?.every((workspace) => pending.held.has(workspace))
    ) {
      inherited.set(id, pending.folded)
    }
  }
  return inherited
}

function syncBotFoldMirror(): void {
  mirrorArrivingBotFolds(pendingBotFolds.size ? inheritedBotFolds : undefined)
}

function savePendingBotFolds(retryLock = true): void {
  if (!pendingBotFolds.size) {
    return
  }
  if (savingBotFolds) {
    botFoldSaveRequested = true
    return
  }
  savingBotFolds = true
  let handled: Map<string, ArrivingBotFold> | undefined
  let changed = false
  const waiting = new Set<string>()
  void saveFolders((layout) => {
    handled = new Map(pendingBotFolds)
    const inherited = inheritedBotFolds(layout.folders)
    const folders = layout.folders.map((folder) => {
      const folded = inherited.get(folder.id)
      if (folded === undefined || folded === folder.folded) {
        return folder
      }
      const reveal = folded ? pendingBotFolderReveal(folder.id) : undefined
      if (reveal) {
        waiting.add(folder.id)
        if (!waitingForReveal.has(reveal)) {
          waitingForReveal.add(reveal)
          void reveal.then(() => savePendingBotFolds())
        }
        return folder
      }
      changed = true
      return { ...folder, folded }
    })
    return changed ? { ...layout, folders } : layout
  }).then((saved) => {
    if (handled && (saved || !changed)) {
      for (const [id, choice] of handled) {
        if (pendingBotFolds.get(id) === choice && !waiting.has(id)) {
          pendingBotFolds.delete(id)
        }
      }
    }
    savingBotFolds = false
    syncBotFoldMirror()
    if (botFoldSaveRequested) {
      botFoldSaveRequested = false
      savePendingBotFolds()
    } else if (
      !handled &&
      retryLock &&
      pendingBotFolds.size &&
      inheritedBotFolds(readBotFolders()).size
    ) {
      savePendingBotFolds(false)
    }
  })
}

/** What this window holds under each heading, however grouped. */
function heldByHeading(folders: readonly BotFolder[]): Map<string, string[]> {
  const held = heldByBotFolder(folders)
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
  return held
}

function departureGroups(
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

function followMainDeparture(
  foldsByWindow: NonNullable<WindowOwnershipSnapshot['foldsByWindow']>,
  folders: readonly BotFolder[],
  arrived: ReadonlyMap<string, readonly string[]>,
  leftFrom: ReadonlyMap<string, string>
): void {
  const byTransfer = new Map<string, Set<string>>()
  for (const { id } of folders) {
    const workspaces = arrived.get(botFolderFoldKey(id))
    if (!workspaces) {
      continue
    }
    const origins = new Set(
      workspaces.map((ws) => {
        const from = leftFrom.get(ws)!
        const source = foldsByWindow[from]
        return from === MAIN_WINDOW_KEY
          ? source?.botFolderHandoffId
          : source?.botFolderOrigins?.find(([folder]) => folder === id)?.[1]
      })
    )
    const [origin] = origins
    if (origin && origins.size === 1) {
      const ids = byTransfer.get(origin) ?? new Set<string>()
      ids.add(id)
      byTransfer.set(origin, ids)
    }
  }
  const members = botFolderMembers(folders)
  const original = indexBotFolders(folders).byKey
  for (const [transfer, ids] of byTransfer) {
    followBotFolderHandoff(transfer, ids, (active, settled) => {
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
        const incoming = arrived.get(key)
        if (
          !folder ||
          !unchanged(id, members) ||
          !held.get(key)?.some((ws) => incoming?.includes(ws)) ||
          path.length !== now.length ||
          path.some((parent, i) => parent.id !== now[i]?.id)
        ) {
          stopReceivingBotFolds(id)
          changed = true
          continue
        }
        const target = pending.get(id) ?? folder.folded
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
    })
  }
}

/** What moves here arrives folded as it was where it left; a heading this window already has keeps its state. */
export function applyOwnershipSnapshot(next: WindowOwnershipSnapshot): void {
  const previous = getWindowOwnershipSnapshot()
  const hydrated = hasWindowOwnershipSnapshotHydrated()
  const { foldsByWindow = {} } = next
  const here = currentWindowKey()
  const moves = movedWorkspaces(previous.ownerByWorkspace, next.ownerByWorkspace)
  if (!hydrated) {
    stopReceivingBotFolds()
  } else if (!isMainWindow() && moves.some(({ from }) => from === here)) {
    const before = heldByBotFolder(readBotFolders())
    retainReceivingBotFolds(
      (id) =>
        before.get(botFolderFoldKey(id))?.some((ws) => next.ownerByWorkspace[ws] === here) ?? false
    )
  }
  const leftFrom = new Map<string, string>(
    hydrated
      ? moves
          .filter(({ from, to }) => to === here && foldsByWindow[from])
          .map(({ workspace, from }) => [workspace, from])
      : Object.entries(foldsByWindow).flatMap(([from, folds]) =>
          (folds.departedWorkspaces ?? []).flatMap((workspace) =>
            next.ownerByWorkspace[workspace] === here ? [[workspace, from] as const] : []
          )
        )
  )
  if (isMainWindow()) {
    const transfer = foldsByWindow[MAIN_WINDOW_KEY]?.botFolderHandoffId
    if (!hydrated) {
      snapshotBotFolderHandoff(undefined)
    } else {
      releaseBotFolderDepartures(
        moves.filter(({ to }) => to === here).map(({ workspace }) => workspace)
      )
      if (transfer) {
        const departing = moves
          .filter(({ from }) => from === here)
          .map(({ workspace }) => workspace)
        const before = heldByBotFolder(readBotFolders())
        const leaving = new Set(
          [...before].flatMap(([key, members]) =>
            members.some((ws) => departing.includes(ws))
              ? [key.slice(BOT_FOLDER_FOLD_PREFIX.length)]
              : []
          )
        )
        snapshotBotFolderHandoff(transfer, leaving, departing)
      }
    }
  }
  setWindowOwnershipSnapshot(next, { hydrated: true })
  const botFolders = leftFrom.size ? readBotFolders() : []
  const held = leftFrom.size
    ? hydrated
      ? heldByHeading(botFolders)
      : heldByBotFolder(botFolders)
    : new Map<string, string[]>()
  if (!hydrated || !isMainWindow()) {
    pendingBotFolds.clear()
  } else {
    for (const [id, { held }] of pendingBotFolds) {
      for (const workspace of held) {
        if ((next.ownerByWorkspace[workspace] ?? MAIN_WINDOW_KEY) !== MAIN_WINDOW_KEY) {
          held.delete(workspace)
        }
      }
      if (!held.size) {
        pendingBotFolds.delete(id)
      }
    }
    if (leftFrom.size) {
      rememberBotFoldArrivals(leftFrom, foldsByWindow, botFolders, held)
    }
    savePendingBotFolds()
  }
  syncBotFoldMirror()
  if (leftFrom.size === 0) {
    return
  }

  const arrived = new Map(
    [...held].filter(
      ([key, workspaces]) =>
        !isWholeListGroupKey(key) && workspaces.every((workspace) => leftFrom.has(workspace))
    )
  )
  if (hydrated) {
    for (const workspace of leftFrom.keys()) {
      arrived.set(getLineageGroupKey(workspace), [workspace])
      arrived.set(getLineageGroupKey(getWorktreeIdFromHostIdentity(workspace)), [workspace])
    }
  }
  const folded = new Set(
    Object.entries(foldsByWindow).flatMap(([window, folds]) =>
      departureGroups(window, folds, botFolders).filter((key) =>
        arrived.get(key)?.some((ws) => leftFrom.get(ws) === window)
      )
    )
  )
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
  const botChatFolds = !hydrated
    ? state.botChatFolds
    : Object.assign(
        Object.fromEntries(Object.entries(state.botChatFolds).filter(([key]) => !(key in stale))),
        ...Object.entries(foldsByWindow).map(([window, folds]) =>
          chatFoldsOf(folds.botChatFolds, (from) => from === window)
        )
      )
  useAppStore.setState({ collapsedGroups, botChatFolds })
  if (!isMainWindow()) {
    followMainDeparture(foldsByWindow, botFolders, arrived, leftFrom)
  }
  void window.api.ui
    .set({
      collapsedGroups: [...collapsedGroups],
      botChatFolds,
      ...(!isMainWindow() && { botFolderOrigins: receivingBotFolderOrigins() })
    })
    .catch(console.error)
}
