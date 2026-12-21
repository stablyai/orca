// A person's Bots layout by machine: titles, folds and which machine each bot is listed under.
import { BotMachineGroupsSet } from '../../../../shared/rpc-contract/bots-machine-groups-params'
import {
  botMachineGroupsSlotOf,
  writeBotMachineGroups
} from '../../../bots/bot-machine-groups-store'
import { defineMethod, InvalidArgumentError } from '../core'

const NO_SLOT = 'This Orca keeps a Bots layout only for its own signed-in account.'

export const BOT_MACHINE_GROUPS_METHODS = [
  defineMethod({
    name: 'bots.machineGroups.set',
    permission: 'workspace',
    share: 'not-shared',
    params: BotMachineGroupsSet,
    handler: (params, context) => {
      const slot = botMachineGroupsSlotOf(context)
      if (!slot) {
        throw new InvalidArgumentError(NO_SLOT)
      }
      const write = writeBotMachineGroups(
        context.runtime,
        slot,
        params.groups,
        params.baseUpdatedAt
      )
      if (write.saved) {
        // The person's other windows and phones re-read the list, which carries their own slot.
        context.runtime.notifyBotsChanged()
      }
      return write
    }
  })
]
