import {
  botClaimsOf,
  departureGroups,
  followMainDeparture,
  heldByBotFolder,
  restoreBotFolderOrigins
} from './bot-folder-arrivals'
import { keepDeferredCloses, takeDeferredCloses } from './deferred-bot-closes'
import { botFolderBranch } from '@/components/bots/folders/bot-folder-clicks'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isMainWindow,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import {
  cancelPendingBotFolderToggle,
  hasPendingBotFolderToggle,
  foldsBeforeLaterClicks,
  mirrorArrivingBotFolds,
  pendingBotFolderReveal,
  readBotFolderFoldRevision,
  readBotFolders,
  saveFolders
} from '@/components/bots/folders/bot-folder-storage'
import type { BotFolder, FolderLayout } from '@/components/bots/folders/bot-sidebar-folders'
import {
  botFolderMembers,
  receivingBotFolderOrigins,
  releaseBotFolderDepartures,
  retainReceivingBotFolds,
  returningBotFolderFold,
  snapshotBotFolderHandoff,
  stopReceivingBotFolds,
  takeDeferredBotFolderOrigins,
  unchangedBotBranch
} from '@/components/bots/folders/bot-folder-handoff'
import { computeUnmountedSidebarRows } from '@/components/sidebar/worktree-list/listing/visible-worktrees'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { BOT_FOLDER_FOLD_PREFIX, botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import {
  getLineageGroupKey,
  isWholeListGroupKey
} from '../../../../shared/sidebar-list/sections/group-keys'
import { pickBotChatFoldsForClaims } from '../../../../shared/ui-chrome/bot-fold-carryover'
import { movedWorkspaces } from '../../../../shared/window-ownership/window-ownership-snapshot-reader'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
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

type ArrivingBotFold = {
  arrivedAt?: number
  foldedBefore: boolean
  members: ReturnType<typeof botFolderMembers>
  folded: boolean
  together: Set<string>
  origin?: string
  held: Set<string>
  deferred?: boolean
  resumed?: string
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
  const arrivedAt = performance.timeOrigin + performance.now()
  const members = botFolderMembers(folders)
  const unchanged = unchangedBotBranch(folders)
  for (const folder of folders) {
    const { id, folded: foldedBefore } = folder
    const key = botFolderFoldKey(id)
    const workspaces = held.get(key)
    if (!workspaces) {
      continue
    }
    const arrivals = workspaces.filter((workspace) => leftFrom.has(workspace))
    if (!arrivals.length) {
      continue
    }
    const originOf = (workspace: string) =>
      foldsByWindow[leftFrom.get(workspace)!]!.botFolderOrigins?.find(([name]) => name === id)?.[1]
    if (arrivals.length !== workspaces.length) {
      const pending = pendingBotFolds.get(id)
      if (pending) {
        // A member of the original group returning starts a different ownership interval.
        if (arrivals.some((ws) => pending.together.has(ws))) {
          pendingBotFolds.delete(id)
        } else {
          for (const ws of arrivals) {
            pending.held.add(ws)
            if (
              pending.origin &&
              originOf(ws) === pending.origin &&
              returningBotFolderFold(pending.origin, ws, folder, unchanged) === pending.folded
            ) {
              pending.together.add(ws)
            }
          }
        }
      }
      continue
    }
    const choices = arrivals.map((workspace) => {
      const source = foldsByWindow[leftFrom.get(workspace)!]!
      const origin = originOf(workspace)
      return origin
        ? returningBotFolderFold(origin, workspace, folder, unchanged)
        : source.collapsedGroups.includes(key)
    })
    if (choices.includes(undefined)) {
      continue
    }
    cancelPendingBotFolderToggle(id, arrivedAt)
    const origin = originOf(arrivals[0]!)
    pendingBotFolds.set(id, {
      arrivedAt,
      foldedBefore,
      members,
      folded: choices.includes(true),
      origin: arrivals.every((ws) => originOf(ws) === origin) ? origin : undefined,
      together: new Set(workspaces),
      held: new Set(workspaces),
      revision: readBotFolderFoldRevision(id)
    })
  }
}

function inheritedBotFolds(
  folders: readonly BotFolder[],
  waiting?: Set<string>
): Map<string, boolean> {
  const held = heldByBotFolder(folders)
  const unchanged = unchangedBotBranch(folders)
  const inherited = new Map<string, boolean>()
  for (const { id, folded } of folders) {
    const pending = pendingBotFolds.get(id)
    const current = held.get(botFolderFoldKey(id))
    if (
      pending &&
      pending.foldedBefore === folded &&
      pending.revision === readBotFolderFoldRevision(id) &&
      unchanged(id, pending.members) &&
      (pending.resumed === undefined || pending.resumed === botFolderBranch(folders, id)) &&
      (current?.every((workspace) => pending.held.has(workspace)) ?? pending.resumed !== undefined)
    ) {
      const reveal = waiting && pending.folded && !folded && pendingBotFolderReveal(id)
      if (reveal) {
        pending.deferred = true
        waiting.add(id)
        if (!waitingForReveal.has(reveal)) {
          waitingForReveal.add(reveal)
          void reveal.then(() => savePendingBotFolds())
        }
      } else if (!pending.deferred || pending.held.isSubsetOf(pending.together)) {
        // Keep the original choice while waiting, but never pass it on to independent arrivals.
        inherited.set(id, pending.folded)
      }
    }
  }
  return inherited
}

// A renderer can disappear without pagehide. Keep recovery in step with the live choice.
function mirroredBotFolds(folders: readonly BotFolder[]): Map<string, boolean> {
  const inherited = inheritedBotFolds(folders)
  const closes: [string, Set<string>][] = []
  for (const [id, pending] of pendingBotFolds) {
    if (
      inherited.get(id) &&
      !pending.foldedBefore &&
      !hasPendingBotFolderToggle(id) &&
      (pending.resumed || (pending.deferred && savingBotFolds) || pendingBotFolderReveal(id))
    ) {
      closes.push([id, pending.held])
    }
  }
  keepDeferredCloses(folders, closes)
  return inherited
}

function resumeBotCloses(next: WindowOwnershipSnapshot): void {
  const closes = takeDeferredCloses(next)
  if (!closes.length) {
    return
  }
  const members = botFolderMembers(readBotFolders())
  for (const { id, here, branch } of closes) {
    if (!hasPendingBotFolderToggle(id) && !readBotFolderFoldRevision(id)) {
      pendingBotFolds.set(id, {
        members,
        held: new Set(here),
        together: new Set(here),
        revision: 0,
        folded: true,
        foldedBefore: false,
        deferred: true,
        resumed: branch
      })
    }
  }
  savePendingBotFolds()
}

function syncBotFoldMirror(): void {
  if (isMainWindow() && !pendingBotFolds.size) {
    keepDeferredCloses([], [])
  }
  mirrorArrivingBotFolds(pendingBotFolds.size ? mirroredBotFolds : undefined)
}

function savePendingBotFolds(retry = true): void {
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
  const edit = (layout: FolderLayout) => {
    // This edit includes requests that arrived while waiting for the lock.
    botFoldSaveRequested = false
    handled = new Map(pendingBotFolds)
    const inherited = inheritedBotFolds(layout.folders, waiting)
    const folders = layout.folders.map((folder) => {
      const folded = inherited.get(folder.id)
      if (folded === undefined || folded === folder.folded) {
        return folder
      }
      changed = true
      return { ...folder, folded }
    })
    return changed ? { ...layout, folders } : layout
  }
  void saveFolders(edit, { foldedAt: pendingBotFolds }).then((saved) => {
    if (handled && (saved || !changed)) {
      for (const [id, choice] of handled) {
        if (pendingBotFolds.get(id) === choice && !waiting.has(id)) {
          pendingBotFolds.delete(id)
        }
      }
    } else if (!retry && !botFoldSaveRequested) {
      // A failed recovery has no live reveal left to retire its preview.
      for (const [id, choice] of pendingBotFolds) {
        if (choice.resumed && !waiting.has(id)) {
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
      !saved &&
      (!handled || changed) &&
      retry &&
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
    if (row.type === 'host-header') {
      // A host's threads without a project come before its first heading.
      above.length = 0
    } else if (row.type === 'header') {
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

/** What moves here arrives folded as it was where it left; a heading this window already has keeps its state. */
export function applyOwnershipSnapshot(next: WindowOwnershipSnapshot): void {
  const previous = getWindowOwnershipSnapshot()
  const hydrated = hasWindowOwnershipSnapshotHydrated()
  const { foldsByWindow = {} } = next
  const here = currentWindowKey()
  const moves = movedWorkspaces(previous.ownerByWorkspace, next.ownerByWorkspace)
  const deferred = hydrated ? undefined : takeDeferredBotFolderOrigins()
  let released = false
  if (!hydrated) {
    stopReceivingBotFolds()
  } else if (!isMainWindow() && moves.some(({ from }) => from === here)) {
    const before = heldByBotFolder(readBotFolders())
    released = retainReceivingBotFolds(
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
    } else if (transfer) {
      const departing = moves.filter(({ from }) => from === here).map(({ workspace }) => workspace)
      const folders = readBotFolders()
      const before = heldByBotFolder(folders)
      const leaving = new Set(
        [...before].flatMap(([key, members]) =>
          members.some((ws) => departing.includes(ws))
            ? [key.slice(BOT_FOLDER_FOLD_PREFIX.length)]
            : []
        )
      )
      snapshotBotFolderHandoff(
        transfer,
        leaving,
        departing,
        foldsByWindow[here]?.pendingBotFolderFolds,
        { folders, earlier: foldsBeforeLaterClicks(transfer, foldsByWindow[here]) }
      )
    }
  }
  setWindowOwnershipSnapshot(next, { hydrated: true })
  if (deferred?.length) {
    restoreBotFolderOrigins(deferred)
  }
  const botFolders = leftFrom.size ? readBotFolders() : []
  const held = leftFrom.size
    ? hydrated
      ? heldByHeading(botFolders)
      : heldByBotFolder(botFolders)
    : new Map<string, string[]>()
  if (!hydrated || !isMainWindow()) {
    pendingBotFolds.clear()
    if (isMainWindow()) {
      resumeBotCloses(next)
    }
  } else {
    for (const [id, pending] of pendingBotFolds) {
      const { held, together } = pending
      if (pending.folded && !pending.foldedBefore && pendingBotFolderReveal(id)) {
        pending.deferred = true
      }
      for (const workspace of held) {
        if ((next.ownerByWorkspace[workspace] ?? MAIN_WINDOW_KEY) !== MAIN_WINDOW_KEY) {
          held.delete(workspace)
        }
      }
      // A reveal kept this heading open. Later arrivals never inherited the deferred close.
      if (!held.size || (pending.deferred && held.isDisjointFrom(together))) {
        pendingBotFolds.delete(id)
      }
    }
    if (leftFrom.size) {
      rememberBotFoldArrivals(leftFrom, foldsByWindow, botFolders, held)
    }
    releaseBotFolderDepartures(
      moves.filter(({ to }) => to === here).map(({ workspace }) => workspace)
    )
    if (!savingBotFolds || leftFrom.size) {
      savePendingBotFolds()
    }
  }
  syncBotFoldMirror()
  if (leftFrom.size === 0) {
    if (released) {
      appStoreActions.setCollapsedGroups(
        useAppStore.getState().collapsedGroups,
        receivingBotFolderOrigins()
      )
    }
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
    followMainDeparture(foldsByWindow, botFolders, held, leftFrom)
  }
  const botFolderOrigins = isMainWindow() ? undefined : receivingBotFolderOrigins()
  const pending = new Set(botFolderOrigins?.map(([id]) => id))
  void window.api.ui
    .set({
      collapsedGroups: [...collapsedGroups],
      botChatFolds,
      ...(botFolderOrigins && {
        botFolderOrigins,
        savedBotFolderFolds: botFolders.flatMap(({ id, folded }) =>
          pending.has(id) ? [[id, folded] as const] : []
        )
      })
    })
    .catch(console.error)
}
