// Orca-to-Orca bot migration RPC methods: `bots.export` and `bots.import`.
import {
  BotMigrationExportParams,
  BotMigrationImportParams
} from '../../../../shared/rpc-contract/bots-migration-params'
import { botsRootFolder } from '../../../bots/bot-home'
import { exportBotMigrationBundle } from '../../../bots/bot-migration-export'
import { importBotMigrationBundle } from '../../../bots/bot-migration-import'
import { defineMethod, InvalidArgumentError } from '../core'
import { ownerOnly } from './bots-caller-gates'

export const BOT_MIGRATION_METHODS = [
  defineMethod({
    name: 'bots.export',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMigrationExportParams,
    handler: async ({ bot: selector }, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      ownerOnly(context, 'Run `orca bot export` from your own terminal, not from a bot chat.')
      const key = selector.toLowerCase()
      const bot =
        runtime.bots.list().find((entry) => entry.id === selector) ??
        runtime.bots.list().find((entry) => entry.name.toLowerCase() === key)
      if (!bot) {
        throw new InvalidArgumentError(`No bot named ${selector}.`)
      }
      const automations = runtime.listAutomationsForScope({}).automations
      const bundle = await exportBotMigrationBundle({
        bot,
        automations,
        itemsStore: runtime.botItems.store()
      })
      return { bundle }
    }
  }),
  defineMethod({
    name: 'bots.import',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMigrationImportParams,
    handler: async ({ bundle, name, agent, enableAutomations, dryRun }, context) => {
      const { runtime } = context
      runtime.bots.assertEnabled()
      ownerOnly(context, 'Run `orca bot import` from your own terminal, not from a bot chat.')
      const report = await importBotMigrationBundle(
        {
          bots: runtime.bots,
          botsRoot: () => botsRootFolder(),
          createAutomation: async (input) => {
            const automation = await runtime.createAutomation(input)
            return { id: automation.id }
          },
          itemsStore: runtime.botItems.store()
        },
        bundle,
        {
          ...(name !== undefined ? { name } : {}),
          ...(agent !== undefined ? { agent } : {}),
          ...(enableAutomations !== undefined ? { enableAutomations } : {}),
          ...(dryRun !== undefined ? { dryRun } : {})
        }
      )
      if (!dryRun) {
        runtime.notifyMcpServersChanged?.()
      }
      return { report }
    }
  })
] as const
