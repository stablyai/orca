// The Bots layout by machine as this window knows it: each host's copy of the signed-in person's
// layout, the newest of which shows. An edit goes only to hosts that offered this person a slot.
import { useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  EMPTY_BOT_MACHINE_GROUPS,
  newestBotMachineGroups,
  normalizeBotMachineGroups,
  type BotMachineGroups
} from '../../../shared/bots/bot-machine-groups'
import { readBotHostState } from './bot-catalog-snapshot'
import { botHostTarget } from './bot-hosts'

export type BotMachine = { id: string; name: string }
type HostCopy = { machine?: BotMachine; groups?: BotMachineGroups }
export type BotMachineGroupsView = {
  groups: BotMachineGroups
  /** Each answering host as a machine; a host of an older version names none. */
  machines: ReadonlyMap<ExecutionHostId, BotMachine>
  /** False while no host keeps a layout for this person, so nothing can be saved. */
  canSave: boolean
}

const copies = new Map<ExecutionHostId, HostCopy>()
// An edit shown before its hosts answer.
let unsaved: BotMachineGroups | null = null
const listeners = new Set<() => void>()
let view: BotMachineGroupsView = {
  groups: EMPTY_BOT_MACHINE_GROUPS,
  machines: new Map(),
  canSave: false
}

function publish(): void {
  const held = [...copies.values()].flatMap((copy) => (copy.groups ? [copy.groups] : []))
  view = {
    groups: newestBotMachineGroups(unsaved ? [...held, unsaved] : held),
    machines: new Map(
      [...copies].flatMap(([hostId, copy]) => (copy.machine ? [[hostId, copy.machine]] : []))
    ),
    canSave: held.length > 0
  }
  for (const listener of listeners) {
    listener()
  }
}

function readMachine(raw: unknown): BotMachine | undefined {
  const value: Record<string, unknown> = raw && typeof raw === 'object' ? { ...raw } : {}
  const { id, name } = value
  return typeof id === 'string' && id && typeof name === 'string' ? { id, name } : undefined
}

/** Takes a host's `bots.list` answer: who it is, and this person's layout when it keeps one. */
export function noteBotMachineGroupsRead(
  hostId: ExecutionHostId,
  answer: { botMachine?: unknown; botMachineGroups?: unknown }
): void {
  const machine = readMachine(answer.botMachine)
  const groups =
    answer.botMachineGroups === undefined
      ? undefined
      : normalizeBotMachineGroups(answer.botMachineGroups)
  const before = copies.get(hostId)
  if (
    before?.machine?.id === machine?.id &&
    before?.machine?.name === machine?.name &&
    before?.groups?.updatedAt === groups?.updatedAt &&
    Boolean(before?.groups) === Boolean(groups)
  ) {
    return
  }
  copies.set(hostId, { ...(machine && { machine }), ...(groups && { groups }) })
  publish()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBotMachineGroups(): BotMachineGroupsView {
  return useSyncExternalStore(subscribe, () => view)
}

type SetAnswer = { saved?: unknown; groups?: unknown }

/** Applies an edit to the newest layout and saves it on every connected host that keeps this person's.
 *  A host holding a copy the edit was not made on keeps it; that newer copy then shows instead. */
export async function editBotMachineGroups(
  edit: (groups: BotMachineGroups, now: number) => BotMachineGroups
): Promise<void> {
  const before = view.groups
  const next = edit(before, Date.now())
  if (next === before) {
    return
  }
  const hosts = [...copies].flatMap(([hostId, copy]) =>
    copy.groups && readBotHostState(hostId) === 'live' ? [{ hostId, base: copy.groups }] : []
  )
  if (!hosts.length) {
    toast.error(translate('bots.machines.saveUnavailable', 'Sign in to Orca to save this layout.'))
    return
  }
  unsaved = next
  publish()
  const answers = await Promise.all(
    hosts.map(async ({ hostId, base }) => {
      try {
        const answer = await callRuntimeRpc<SetAnswer>(
          botHostTarget(hostId),
          'bots.machineGroups.set',
          { baseUpdatedAt: base.updatedAt, groups: next }
        )
        copies.set(hostId, {
          ...copies.get(hostId),
          groups: normalizeBotMachineGroups(answer.groups)
        })
        return answer.saved === true ? 'saved' : 'newer'
      } catch {
        return 'failed'
      }
    })
  )
  if (unsaved === next) {
    unsaved = null
  }
  publish()
  if (answers.includes('newer')) {
    toast.message(
      translate(
        'bots.machines.newer',
        'This layout was changed on another device. Showing the newer one.'
      )
    )
  } else if (!answers.includes('saved')) {
    toast.error(translate('bots.machines.saveFailed', 'Could not save the Bots layout.'))
  }
}

/** Test and fixture reset. */
export function resetBotMachineGroupsClient(): void {
  copies.clear()
  unsaved = null
  publish()
}
