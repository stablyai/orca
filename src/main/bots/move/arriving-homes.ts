import { basename } from 'node:path'
import type { Bot } from '#shared/bot-types'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'

/** No list shows the home of a bot whose move here is not decided. Its folder's name is unique to it. */
export function withoutArrivingHomes<
  T extends Pick<FolderWorkspace, 'folderPath' | 'connectionId'>
>(workspaces: T[], bots: readonly Pick<Bot, 'arriving' | 'folder'>[]): T[] {
  const arriving = new Set(bots.flatMap((bot) => (bot.arriving ? [bot.folder] : [])))
  return arriving.size === 0
    ? workspaces
    : workspaces.filter((entry) => entry.connectionId || !arriving.has(basename(entry.folderPath)))
}
