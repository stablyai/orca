import type { BotGroup } from '../../../../src/shared/bots/bot-group-schema'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { withoutReplacedProcesses } from '../../bots/bot-link-host-reads'
import { hostBotsKey } from '../../bots/host-bots-read'
import type { KeptComputerBots } from '../../bots/kept-computer-bots'
import type { DirectPairing } from '../../host-descriptors/direct-pairing-installations'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeComputerBots, HomeRelayedBotGroups } from './home-bots-query'
import {
  bestHomeRoutes,
  foldComputerRead,
  keptComputerEntries,
  type HomeComputerEntry
} from './home-computer-record'

export type HomeRelayedGroupTarget = {
  key: string
  pairedHostId: string
  executionHost: ExecutionHostId
}

const succeeded = (entry: HomeComputerEntry): boolean =>
  entry.answer.kind === 'bots' || entry.answer.kind === 'no-capability'

const isOwnEntry = (entry: HomeComputerEntry): boolean =>
  entry.key === hostBotsKey(entry.pairedHostId)

/** Winning live relayed servers that should list their bot groups: skips direct-paired or losing
 *  duplicate routes, switched-off paired hosts, and empty servers with no kept rooms to clear. */
export function selectHomeRelayedGroupTargets(input: {
  hosts: readonly { id: string }[]
  hostStates: Readonly<Record<string, ConnectionState>>
  unreachableHosts: ReadonlySet<string>
  botsByHost: Readonly<Record<string, HomeComputerBots | undefined>>
  freshHosts: ReadonlySet<string>
  kept: Readonly<Record<string, KeptComputerBots | undefined>>
  hydrated: ReadonlySet<string>
  pairings: ReadonlyMap<string, DirectPairing>
}): HomeRelayedGroupTarget[] {
  const all: HomeComputerEntry[] = []
  for (const host of input.hosts) {
    const offline = input.unreachableHosts.has(host.id)
    const read = input.botsByHost[host.id]
    const last = input.kept[host.id]
    const hydrated = input.hydrated.has(host.id)
    if (input.hostStates[host.id] === 'connected' && read && input.freshHosts.has(host.id)) {
      const folded = foldComputerRead(host.id, last, read)
      all.push(...(hydrated ? folded.entries : folded.entries.filter(succeeded)))
    } else if (last) {
      all.push(...keptComputerEntries(last, offline ? 'offline' : 'pending'))
    }
  }
  const switchedOff = new Set(
    all.flatMap((entry) =>
      isOwnEntry(entry) && entry.answer.kind === 'bots' && !entry.answer.enabled
        ? [entry.pairedHostId]
        : []
    )
  )
  const eligible = withoutReplacedProcesses(all, input.pairings).filter(
    (entry) =>
      entry.executionHost === LOCAL_EXECUTION_HOST_ID || !switchedOff.has(entry.pairedHostId)
  )
  const targets: HomeRelayedGroupTarget[] = []
  for (const entry of bestHomeRoutes(eligible)) {
    if (
      entry.executionHost === LOCAL_EXECUTION_HOST_ID ||
      entry.mode !== 'live' ||
      !input.freshHosts.has(entry.pairedHostId) ||
      entry.answer.kind !== 'bots' ||
      !entry.answer.enabled
    ) {
      continue
    }
    const hasKeptGroups = (input.kept[entry.pairedHostId]?.groupsByKey[entry.key]?.length ?? 0) > 0
    if (entry.answer.bots.length === 0 && !hasKeptGroups) {
      continue
    }
    targets.push({
      key: entry.key,
      pairedHostId: entry.pairedHostId,
      executionHost: entry.executionHost
    })
  }
  return targets
}

/** Merges resolved relayed rooms from the same live connection into each paired host's read. */
export function mergeHomeRelayedBotGroups(input: {
  reads: Readonly<Record<string, HomeComputerBots | undefined>>
  freshHosts: ReadonlySet<string>
  targets: readonly HomeRelayedGroupTarget[]
  results: readonly (HomeRelayedBotGroups | undefined)[]
}): Readonly<Record<string, HomeComputerBots | undefined>> {
  const extrasByHost = new Map<string, Record<string, readonly BotGroup[]>>()
  input.targets.forEach((target, at) => {
    if (!input.freshHosts.has(target.pairedHostId)) {
      return
    }
    const read = input.reads[target.pairedHostId]
    const result = input.results[at]
    if (!read || !result || result.groups === null || result.epoch !== read.epoch) {
      return
    }
    let extras = extrasByHost.get(target.pairedHostId)
    if (!extras) {
      extras = {}
      extrasByHost.set(target.pairedHostId, extras)
    }
    extras[target.key] = result.groups
  })
  if (extrasByHost.size === 0) {
    return input.reads
  }
  const merged: Record<string, HomeComputerBots | undefined> = { ...input.reads }
  for (const [hostId, extras] of extrasByHost) {
    const read = input.reads[hostId]
    if (read) {
      merged[hostId] = { ...read, groupsByKey: { ...read.groupsByKey, ...extras } }
    }
  }
  return merged
}
