// Each signed-in person's Bots layout by machine, kept on this host in a slot of their own. A caller
// reads and writes only the slot of the account its connection proved; no account means no slot.
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import {
  EMPTY_BOT_MACHINE_GROUPS,
  normalizeBotMachineGroups,
  type BotMachineGroups
} from '../../shared/bots/bot-machine-groups'
import {
  isAgentRpcCaller,
  type RpcCallerIdentity
} from '../runtime/rpc/callers/rpc-caller-identity'
import type { RpcCallerScope } from '../runtime/rpc/callers/rpc-caller-scope'
import type { DeviceSelfRpcContext, RpcContext } from '../runtime/rpc/core'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'

/** The slot of this computer's own window while it is signed out. */
const THIS_COMPUTER_SLOT = 'this-computer'

export type BotMachineGroupsCaller = {
  caller?: RpcCallerIdentity | undefined
  callerScope?: RpcCallerScope | undefined
  clientKind?: RpcContext['clientKind']
  plugin?: unknown
  deviceSelf?: Pick<DeviceSelfRpcContext, 'orcaAccount'> | undefined
  runtime: Partial<Pick<OrcaRuntimeService, 'pairedDeviceAccount'>> & {
    getConnectorCloud?: () => Pick<ConnectorCloud, 'signedInAccount'> | null
  }
}

/** Whose layout the caller may read and write here, or null when it has none on this host:
 *  an agent's CLI, a plugin, a teammate of a shared agent, a device that named no account, and an
 *  account other than the one this host is signed in to. */
export function botMachineGroupsSlotOf(context: BotMachineGroupsCaller): string | null {
  const { caller, callerScope } = context
  if (!caller || context.plugin !== undefined || isAgentRpcCaller(caller)) {
    return null
  }
  if (callerScope?.kind === 'bot-share') {
    return null
  }
  const hostAccount = context.runtime.getConnectorCloud?.()?.signedInAccount() ?? null
  if (caller.kind === 'desktop') {
    return hostAccount ? accountSlot(hostAccount) : THIS_COMPUTER_SLOT
  }
  if (caller.kind !== 'paired-device') {
    return null
  }
  // As rpc-caller-typed-by.ts reads it: a desktop's from its own connection, a phone's from its pairing.
  const connectionClaim =
    context.clientKind === 'mobile' ? undefined : (context.deviceSelf?.orcaAccount() ?? null)
  const id = context.runtime.pairedDeviceAccount?.(caller.deviceId, connectionClaim)?.id.trim()
  if (!id || (hostAccount && id !== hostAccount)) {
    return null
  }
  return accountSlot(id)
}

function accountSlot(accountId: string): string {
  return `account:${accountId}`
}

type Slots = Pick<PersistedUIState, 'botMachineGroupsByAccount'>

export function readBotMachineGroups(ui: Slots, slot: string): BotMachineGroups {
  const all = ui.botMachineGroupsByAccount
  return all && Object.hasOwn(all, slot)
    ? normalizeBotMachineGroups(all[slot])
    : EMPTY_BOT_MACHINE_GROUPS
}

export type BotMachineGroupsWrite = { saved: boolean; groups: BotMachineGroups }

/** Saves the slot when the edit was made on the copy held here; otherwise keeps and returns the held
 *  copy, so a client coming back with an old layout never replaces a newer one. */
export function writeBotMachineGroups(
  store: { getUIState(): Slots; updateUIState(updates: Slots): unknown },
  slot: string,
  incoming: unknown,
  baseUpdatedAt: number
): BotMachineGroupsWrite {
  const all = store.getUIState().botMachineGroupsByAccount ?? {}
  const held = readBotMachineGroups({ botMachineGroupsByAccount: all }, slot)
  if (held.updatedAt !== baseUpdatedAt) {
    return { saved: false, groups: held }
  }
  const next = normalizeBotMachineGroups(incoming)
  const groups = { ...next, updatedAt: Math.max(next.updatedAt, held.updatedAt + 1) }
  store.updateUIState({ botMachineGroupsByAccount: { ...all, [slot]: groups } })
  return { saved: true, groups }
}
