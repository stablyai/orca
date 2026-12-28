import type { ActivityBarItem } from './activity-bar-buttons'

type RightSidebarActivityVisibilityState = {
  hasProjectOverview?: boolean
  isFolder: boolean
  isFolderWorkspace: boolean
  /** The workspace runs on an SSH host (directly or through its managed server) or a paired server. */
  hasRemoteHost: boolean
  /** The workspace is a bot's home, whose page keeps only its own panels. */
  isBot: boolean
  /** The workspace is a Project Bot's home page (even before its checkout resolves). */
  isProjectBotPage?: boolean
  /** The workspace is a Project Bot's home with a resolved Project checkout. */
  isProjectBotHome?: boolean
  /** The Project Bot's resolved checkout is a Git repository (enables Source Control). */
  projectBotTargetIsGit?: boolean
  /** The active Project or worker worktree belongs to a Project Bot (adds the Items tab). */
  hasProjectBot?: boolean
  /** The workspace is a bot group's home: members' workers attach to each bot's own home, so its folder panels are always empty. */
  isGroupHome?: boolean
  /** The focused native chat has started orchestration workers, which the Activity panel lists. */
  hasChatWorkers?: boolean
}

export function getVisibleRightSidebarActivityItems(
  items: ActivityBarItem[],
  {
    hasProjectOverview = false,
    isFolder,
    isFolderWorkspace,
    hasRemoteHost,
    isBot,
    isProjectBotPage = false,
    isProjectBotHome = false,
    projectBotTargetIsGit = false,
    hasProjectBot = false,
    isGroupHome = false,
    hasChatWorkers = false
  }: RightSidebarActivityVisibilityState
): ActivityBarItem[] {
  if (isGroupHome) {
    // Plugin panels are app-wide. A group's own folder has no useful workspace panels.
    return items.filter((item) => item.botOnly || item.pluginKey)
  }
  if (isBot) {
    const isProjectBot = isProjectBotPage || isProjectBotHome
    // A bot's own tabs lead; Files comes after, and Project Bots replace Chats with native Project panels.
    return [
      ...items.filter(
        (item) => (item.botOnly || item.botPageOnly) && !(isProjectBot && item.id === 'bot-chats')
      ),
      ...items.filter(
        (item) =>
          item.onBotPage ||
          (isProjectBotHome &&
            ((item.id === 'source-control' && projectBotTargetIsGit) ||
              (item.id === 'ports' && hasRemoteHost)))
      )
    ]
  }
  return items.filter(
    (item) =>
      !item.botPageOnly &&
      (item.botOnly
        ? hasChatWorkers || hasProjectBot
        : (!item.gitOnly ||
            !isFolder ||
            ((isFolderWorkspace || hasProjectOverview) && item.id === 'source-control')) &&
          (!item.folderOnly || (isFolderWorkspace && !isGroupHome)) &&
          (!item.remoteHostOnly || hasRemoteHost))
  )
}
