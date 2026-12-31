// What the package carries for the new bot to register again: its scheduled automations and its
// look-around record (`bot-move-target-registrations.ts` lays them in).
import type { Bot } from '#shared/bot-types'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { botMoveAutomations } from './bot-move-automations'
import { isComputerBoundAutomation } from './bot-move-computer-bound'
import { botMoveLookAround } from './bot-move-look-around'
import type { BotMovePackageEntry } from './bot-move-package'

export function readBotMoveAutomations(
  runtime: OrcaRuntimeService,
  bot: Bot,
  targetPlatform: string
) {
  const boundNames: string[] = []
  const { carried, eventNames, teammateNames } = botMoveAutomations(
    runtime.parts.host.requireStore().listAutomations(),
    bot.id,
    (automation) => {
      const bound = isComputerBoundAutomation(automation, process.platform, targetPlatform)
      if (bound) {
        boundNames.push(automation.name)
      }
      return bound
    }
  )
  return { carried, eventNames, teammateNames, boundNames }
}

export function botMoveRegistrationEntries(
  runtime: OrcaRuntimeService,
  bot: Bot,
  targetPlatform: string
): (BotMovePackageEntry & { bytes: Uint8Array })[] {
  const json = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')
  return [
    {
      path: 'record/automations.json',
      bytes: json(readBotMoveAutomations(runtime, bot, targetPlatform).carried)
    },
    {
      path: 'record/look-around.json',
      bytes: json(botMoveLookAround(runtime.parts.bots.lookAround.get(bot.id)))
    }
  ]
}
