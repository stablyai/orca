import * as z from 'zod'
import {
  normalizeBotMachineGroups,
  type BotMachineGroups
} from '../../../src/shared/bots/bot-machine-groups'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'

// Saves this person's Bots layout by machine on a computer that keeps it; `saved` is false when the
// computer holds a copy the edit was not made on, which it answers with instead.
const machineGroupsSet = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'bots.machine-groups.set',
    method: 'bots.machineGroups.set',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'machine-groups-saved',
      z.looseObject({ saved: z.boolean(), groups: z.unknown() })
    )
  })
)

export async function saveBotMachineGroups(
  client: RpcClient,
  groups: BotMachineGroups,
  baseUpdatedAt: number
): Promise<{ saved: boolean; groups: BotMachineGroups }> {
  const reply = await machineGroupsSet.request(client, { baseUpdatedAt, groups })
  const answer = machineGroupsSet.interpret(reply)
  return { saved: answer.saved, groups: normalizeBotMachineGroups(answer.groups) }
}
