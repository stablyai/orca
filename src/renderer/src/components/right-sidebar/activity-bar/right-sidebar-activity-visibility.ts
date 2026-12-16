import type { ActivityBarItem } from './activity-bar-buttons'

type RightSidebarActivityVisibilityState = {
  hasProjectOverview?: boolean
  isFolder: boolean
  isFolderWorkspace: boolean
  /** The workspace runs on an SSH host (directly or through its managed server) or a paired server. */
  hasRemoteHost: boolean
  /** The workspace is a bot's home, whose page keeps only its own panels. */
  isBot: boolean
  /** The workspace is a bot group's home: members' workers attach to each bot's own home, so its folder panels are always empty. */
  isGroupHome?: boolean
  /** The focused native chat has started orchestration workers, which the Activity panel lists. */
  hasChatWorkers?: boolean
}

/** The right sidebar's tabs for a workspace: a group's home keeps Home and plugin panels, a bot's
 *  home leads with its own tabs, and other workspaces drop the tabs their kind can't use. */
export function getVisibleRightSidebarActivityItems(
  items: ActivityBarItem[],
  {
    hasProjectOverview = false,
    isFolder,
    isFolderWorkspace,
    hasRemoteHost,
    isBot,
    isGroupHome = false,
    hasChatWorkers = false
  }: RightSidebarActivityVisibilityState
): ActivityBarItem[] {
  if (isGroupHome) {
    return items.filter((item) => item.botOnly || item.pluginKey !== undefined)
  }
  if (isBot) {
    // A bot's own tabs lead; Files comes last.
    return [
      ...items.filter((item) => item.botOnly || item.botPageOnly),
      ...items.filter((item) => item.onBotPage)
    ]
  }
  return items.filter(
    (item) =>
      !item.botPageOnly &&
      (item.botOnly
        ? hasChatWorkers
        : (!item.gitOnly ||
            !isFolder ||
            ((isFolderWorkspace || hasProjectOverview) && item.id === 'source-control')) &&
          (!item.folderOnly || (isFolderWorkspace && !isGroupHome)) &&
          (!item.remoteHostOnly || hasRemoteHost))
  )
}
