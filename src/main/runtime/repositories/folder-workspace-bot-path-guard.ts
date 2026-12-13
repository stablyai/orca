import { botHomeFolder } from '../../bots/bot-home'
import { isLocalWslMoveRow } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import type { RuntimeStore } from '../construction/runtime-store-contract'

export function assertBotHomePathUpdate(
  store: RuntimeStore,
  folderWorkspaceId: string,
  folderPath: string | undefined
): void {
  if (folderPath === undefined) {
    return
  }
  const workspace = store.getFolderWorkspaces?.().find((row) => row.id === folderWorkspaceId)
  if (!workspace || folderPath === workspace.folderPath) {
    return
  }
  const bots = store.getBotsIncludingPending?.() ?? store.getBots?.() ?? []
  if (
    bots.some(
      (bot) =>
        bot.folderWorkspaceId === folderWorkspaceId ||
        (isLocalWslMoveRow(workspace) &&
          bot.folderWorkspaceId === bot.id &&
          botHomeFolder(bot) === workspace.folderPath)
    )
  ) {
    throw new Error('Use Move bot home in Bot settings to change this folder.')
  }
}
