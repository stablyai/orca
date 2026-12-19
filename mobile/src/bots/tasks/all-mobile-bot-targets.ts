import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { scopeRpcClientToExecutionHost } from '../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { withoutRelayedTwins, type BotComputerAnswer } from '../bot-link-host-reads'
import type { PhoneBot } from '../host-bots-operations'
import { hostBotsKey } from '../host-bots-read'

/** One bot reachable from Mobile on a directly paired computer or a one-hop relayed server. */
export type MobileBotTarget = {
  /** Stable composite key across all machines: `${pairedHostId}\n${executionHost}\n${bot.id}`. */
  key: string
  /** Execution-host key (`hostBotsKey(pairedHostId, executionHost)`). */
  hostKey: string
  pairedHostId: string
  executionHost: ExecutionHostId
  hostName: string
  installationId?: string
  bot: PhoneBot
  /** Scoped RPC client targeting `executionHost` on `pairedHostId` (null while offline). */
  client: RpcClient | null
  online: boolean
  needsYou: number
}

export type MobileBotMachine = {
  hostKey: string
  pairedHostId: string
  executionHost: ExecutionHostId
  hostName: string
  online: boolean
  botCount: number
}

export type HostBotsSnapshotInput = {
  pairedHostId: string
  hostName: string
  client: RpcClient | null
  online: boolean
  answers: readonly BotComputerAnswer[]
}

export type AggregatedMobileBotTargets = {
  targets: MobileBotTarget[]
  machines: MobileBotMachine[]
  needsYouTotal: number
}

type FlatAnswer = BotComputerAnswer & {
  pairedHostName: string
  baseClient: RpcClient | null
  online: boolean
}

function botIdentityKey(bot: Pick<PhoneBot, 'id' | 'folderWorkspaceId'>): string {
  return `${bot.id}\n${bot.folderWorkspaceId}`
}

function targetPriority(target: MobileBotTarget): number {
  const onlineRank = target.online ? 2 : 0
  const directRank = target.executionHost === LOCAL_EXECUTION_HOST_ID ? 1 : 0
  return onlineRank + directRank
}

/**
 * Aggregates bots across every connected directly paired host and its one-hop relayed servers.
 * Prefers online routes before direct-route deduplication (`withoutRelayedTwins`) plus a secondary
 * `(bot.id, folderWorkspaceId)` guard so a host paired both directly and via a relay never duplicates bots.
 */
export function aggregateMobileBotTargets(
  inputs: readonly HostBotsSnapshotInput[],
  fallbackHostName = 'The computer'
): AggregatedMobileBotTargets {
  const flat: FlatAnswer[] = []
  for (const input of inputs) {
    for (const entry of input.answers) {
      flat.push({
        ...entry,
        pairedHostName: input.hostName || fallbackHostName,
        baseClient: input.client,
        online: input.online
      })
    }
  }

  const onlineDirectInstallations = new Set(
    flat
      .filter(
        (entry) =>
          entry.online && entry.executionHost === LOCAL_EXECUTION_HOST_ID && entry.installationId
      )
      .map((entry) => entry.installationId!)
  )
  const onlineRelayInstallations = new Set(
    flat
      .filter(
        (entry) =>
          entry.online && entry.executionHost !== LOCAL_EXECUTION_HOST_ID && entry.installationId
      )
      .map((entry) => entry.installationId!)
  )
  const filteredFlat = flat.filter((entry) => {
    if (!entry.installationId) {
      return true
    }
    if (
      !entry.online &&
      entry.executionHost === LOCAL_EXECUTION_HOST_ID &&
      onlineRelayInstallations.has(entry.installationId)
    ) {
      return false
    }
    if (
      entry.executionHost !== LOCAL_EXECUTION_HOST_ID &&
      onlineDirectInstallations.has(entry.installationId)
    ) {
      return false
    }
    return true
  })
  const dedupedAnswers = withoutRelayedTwins(filteredFlat)
  const chosenByIdentity = new Map<string, MobileBotTarget>()
  const machineByHostKey = new Map<string, MobileBotMachine>()

  for (const entry of dedupedAnswers) {
    if (entry.answer.kind !== 'bots' || !entry.answer.enabled) {
      continue
    }
    const hostKey = hostBotsKey(entry.pairedHostId, entry.executionHost)
    const hostName =
      entry.executionHost === LOCAL_EXECUTION_HOST_ID
        ? entry.pairedHostName
        : entry.serverLabel || entry.pairedHostName
    const scopedClient =
      entry.baseClient === null
        ? null
        : entry.executionHost === LOCAL_EXECUTION_HOST_ID
          ? entry.baseClient
          : scopeRpcClientToExecutionHost(entry.baseClient, entry.executionHost)

    for (const bot of entry.answer.bots) {
      if (bot.shareViewer) {
        continue
      }
      const candidate: MobileBotTarget = {
        key: `${entry.pairedHostId}\n${entry.executionHost}\n${bot.id}`,
        hostKey,
        pairedHostId: entry.pairedHostId,
        executionHost: entry.executionHost,
        hostName,
        ...(entry.installationId ? { installationId: entry.installationId } : {}),
        bot,
        client: scopedClient,
        online: entry.online && scopedClient !== null,
        needsYou: entry.answer.needsYou[bot.id] ?? 0
      }
      const identity = botIdentityKey(bot)
      const existing = chosenByIdentity.get(identity)
      if (!existing || targetPriority(candidate) > targetPriority(existing)) {
        chosenByIdentity.set(identity, candidate)
      }
    }
  }

  const targets = [...chosenByIdentity.values()].sort((left, right) => {
    const hostOrder = left.hostName.localeCompare(right.hostName)
    if (hostOrder !== 0) {
      return hostOrder
    }
    return left.bot.name.localeCompare(right.bot.name)
  })

  for (const target of targets) {
    const existing = machineByHostKey.get(target.hostKey)
    if (existing) {
      existing.botCount += 1
      existing.online = existing.online || target.online
    } else {
      machineByHostKey.set(target.hostKey, {
        hostKey: target.hostKey,
        pairedHostId: target.pairedHostId,
        executionHost: target.executionHost,
        hostName: target.hostName,
        online: target.online,
        botCount: 1
      })
    }
  }

  const machines = [...machineByHostKey.values()].sort((left, right) =>
    left.hostName.localeCompare(right.hostName)
  )
  const needsYouTotal = targets.reduce((sum, target) => sum + target.needsYou, 0)

  return { targets, machines, needsYouTotal }
}

export function pickDefaultTaskBotTarget(
  targets: readonly MobileBotTarget[],
  lastBotKey: string | null
): MobileBotTarget | null {
  if (targets.length === 0) {
    return null
  }
  if (lastBotKey) {
    const remembered = targets.find((target) => target.key === lastBotKey)
    if (remembered) {
      return remembered
    }
  }
  return targets.find((target) => target.online && !target.bot.paused) ?? targets[0] ?? null
}
