import { folderOf } from '../../folders/bot-folder-drop-plan'
import { botFolderId, botFolderPath, indexBotFolders } from '#shared/bots/folders/bot-folder-tree'
import type { FolderLayout } from '../../folders/bot-sidebar-folders'

type BotDropSlot = { relativeTo: string; after: boolean }

export type BotDropTarget = {
  /** Back where the drag began: every row returns and a release changes nothing. */
  start?: boolean
  folder?: string | null
  relativeTo?: string
  after?: boolean
  /** The same slot named from its other side, for when `relativeTo` leaves the list mid-drag. */
  otherwise?: BotDropSlot
  /** Over the slot the grabbed row left: the group gathers there, but joins no folder. */
  own?: boolean
}

/** A row still in the list, where it stands before any gap opens. */
export type BotRowBox = {
  id: string
  top: number
  height: number
  /** The part of a folder row that takes drops into the folder. */
  headerHeight?: number
}

/** The same places as a single drag's targets, but found by standing geometry, not by the shifted rows. */
export function findBotDropTarget(
  rows: readonly BotRowBox[],
  y: number,
  grabbedId: string,
  layout: FolderLayout
): BotDropTarget | null {
  const last = rows.at(-1)
  const grabbed = rows.find(({ id }) => id === grabbedId)
  const end = last ? last.top + last.height : 0
  // The shorter list ends above the pointer's reach; one row below it still means the end.
  const at = y >= end && y < end + (grabbed?.height ?? 0) ? end - 1 : y
  const index = rows.findIndex(({ top, height }) => at >= top && at < top + height)
  const row = rows[index]
  if (!row) {
    return null
  }
  const container = folderOf(layout, row.id)
  const neighbor = (step: 1 | -1): BotDropSlot | undefined => {
    for (let next = index + step; rows[next]; next += step) {
      if (folderOf(layout, rows[next]!.id) === container) {
        return { relativeTo: rows[next]!.id, after: step === -1 }
      }
    }
    return undefined
  }
  if (row.id === grabbedId) {
    const [slot, otherwise] = [neighbor(1), neighbor(-1)].filter((side) => side !== undefined)
    return slot ? { ...slot, otherwise, own: true } : null
  }
  const fraction = (at - row.top) / (row.headerHeight ?? row.height)
  if (row.id.startsWith('folder:') && ((fraction >= 0.25 && fraction <= 0.75) || fraction > 1)) {
    return { folder: row.id.slice('folder:'.length) }
  }
  const after = fraction > 0.5
  return { relativeTo: row.id, after, otherwise: neighbor(after ? 1 : -1) }
}

/** The target after the list changed under it, or null when nothing beside its slot is left. */
export function keepBotDropTarget(
  target: BotDropTarget,
  rows: readonly { id: string }[]
): BotDropTarget | null {
  const listed = (id: string) => rows.some((row) => row.id === id)
  if (target.relativeTo === undefined) {
    return target.folder && !listed(`folder:${target.folder}`) ? null : target
  }
  if (listed(target.relativeTo)) {
    return target
  }
  return target.otherwise && listed(target.otherwise.relativeTo)
    ? { ...target.otherwise, own: target.own }
    : null
}

/** Index in `rows` the drop lands before, or null when it keeps no position. */
export function findBotDropSlot(
  rows: readonly { id: string }[],
  { relativeTo, after }: { relativeTo?: string; after?: boolean },
  layout: FolderLayout
): number | null {
  const index = rows.findIndex(({ id }) => id === relativeTo)
  if (index === -1 || !relativeTo) {
    return null
  }
  let slot = index + Number(after)
  const folder = botFolderId(relativeTo)
  if (after && folder !== undefined) {
    const { byKey } = indexBotFolders(layout.folders)
    while (rows[slot] && botFolderPath(byKey, rows[slot]!.id).some(({ id }) => id === folder)) {
      slot += 1
    }
  }
  return slot
}
