// Bot computer migration operations extracted from BotController to keep it focused.

import type { Bot } from '../../../shared/bot-types'
import type { BotMigrationRecord } from '../../../shared/bots/bot-migration'
import { botFolderName } from '../../../shared/bots/bot-folder-name'
import type { BotController } from '../bot-controller'
import {
  persistBotStore,
  requireBotStore,
  requireStoredBot,
  withRetiredSourceDeleteAllowed
} from '../bot-controller-store'
import { assertBotNameFree } from '../bot-free-name'
import { makeBotsHome } from '../bot-home-allocation'
import { installVerifiedBotHomeFiles } from './bot-migration-home-transfer'

export type BotControllerMigrationOps = {
  applyMoveState: (
    botId: string,
    change: (current: Bot) => { paused: boolean; move: BotMigrationRecord | undefined }
  ) => Promise<Bot>
  installMigratedBot: (args: {
    botDraft: Omit<Bot, 'folder' | 'folderWorkspaceId'>
    stagedFiles: readonly { relativePath: string; bytes: Buffer; sha256: string }[]
    preferredSlug?: string
  }) => Promise<Bot>
  deleteRetiredSource: (botId: string, deleteFolder: boolean) => Promise<{ deleted: boolean }>
}

export function createBotControllerMigration(
  controller: Pick<BotController, 'deps' | 'serialize' | 'delete'>
): BotControllerMigrationOps {
  const { deps } = controller
  return {
    deleteRetiredSource(botId, deleteFolder) {
      return withRetiredSourceDeleteAllowed(botId, () => controller.delete({ botId, deleteFolder }))
    },
    applyMoveState(botId, change) {
      return controller.serialize(async () => {
        const store = requireBotStore(deps.getStore())
        const current = requireStoredBot(store, botId)
        const { paused, move } = change(current)
        const { move: _removed, ...base } = current
        const next: Bot = {
          ...base,
          paused,
          ...(move ? { move } : {}),
          updatedAt: Date.now()
        }
        store.saveBot(next)
        try {
          await persistBotStore(store)
        } catch (error) {
          store.saveBot(current)
          await persistBotStore(store).catch(() => undefined)
          throw error
        }
        deps.notifyBotsWritten(false)
        return next
      })
    },

    installMigratedBot(args) {
      return controller.serialize(async () => {
        const store = requireBotStore(deps.getStore())
        const existingBots = store.getBotsIncludingPending?.() ?? store.getBots()
        if (existingBots.some((entry) => entry.id === args.botDraft.id)) {
          throw new Error(`Destination bot ID "${args.botDraft.id}" is already in use.`)
        }
        assertBotNameFree(existingBots, args.botDraft.name, null)
        const slug = args.preferredSlug || botFolderName(args.botDraft.name)
        let placed: Bot | null = null
        let createdPath: string | null = null
        const home = await makeBotsHome(
          deps,
          store,
          slug,
          args.botDraft.name,
          args.botDraft.agent,
          async (path, folder) => {
            createdPath = path
            const tempBot: Bot = { ...args.botDraft, folder, folderWorkspaceId: '' }
            await installVerifiedBotHomeFiles({
              stagedFiles: args.stagedFiles,
              destinationHomeDir: path,
              destinationBot: tempBot
            })
            placed = tempBot
          }
        )
        const committed: Bot = {
          ...(placed ?? args.botDraft),
          folder: home.folder,
          folderWorkspaceId: home.folderWorkspaceId,
          updatedAt: Date.now()
        }
        store.saveBot(committed)
        try {
          await persistBotStore(store)
        } catch (error) {
          store.removeBot(committed)
          await persistBotStore(store).catch(() => undefined)
          await deps.deleteFolderWorkspace(home.folderWorkspaceId).catch(() => undefined)
          if (createdPath) {
            await deps.filesystem.removeTree(createdPath).catch(() => undefined)
          }
          throw error
        }
        deps.notifyBotsWritten(true)
        return committed
      })
    }
  }
}
