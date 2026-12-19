import type { BotRowStatus } from '../../../../src/shared/bots/bot-row-status'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { withoutRelayedTwins, type BotComputerAnswer } from '../../bots/bot-link-host-reads'
import type { PhoneBot } from '../../bots/host-bots-operations'
import { hostBotsKey } from '../../bots/host-bots-read'
import type { BotHomePlace } from '../../bots/use-open-bot-home'
import type { BackSwitcherBotSource } from './back-switcher-sections'

export type AggregateBackSwitcherBotsArgs = {
  answers: readonly BotComputerAnswer[]
  hostNamesById: ReadonlyMap<string, string>
  currentHostId?: string
  statusByKey?: ReadonlyMap<string, ReadonlyMap<string, BotRowStatus>>
  fallbackLocal?: {
    hostId: string
    bots: readonly PhoneBot[]
    statusByBotId?: ReadonlyMap<string, BotRowStatus>
    needsYou?: Readonly<Record<string, number>>
  } | null
}

/** Aggregates bots across every paired computer and its relayed servers, deduplicating
 *  servers that are both directly paired and relayed, and attaching host labels when
 *  multiple machines are represented. */
export function aggregateBackSwitcherBots(
  args: AggregateBackSwitcherBotsArgs
): BackSwitcherBotSource[] {
  const { answers, hostNamesById, currentHostId, statusByKey, fallbackLocal } = args
  const validAnswers = answers.filter(
    (entry) => entry.key !== hostBotsKey(entry.pairedHostId, 'relay-inventory')
  )
  const switchedOff = new Set(
    validAnswers.flatMap((entry) =>
      entry.executionHost === LOCAL_EXECUTION_HOST_ID &&
      entry.answer.kind === 'bots' &&
      !entry.answer.enabled
        ? [entry.pairedHostId]
        : []
    )
  )
  const eligible = validAnswers.filter(
    (entry) =>
      entry.executionHost === LOCAL_EXECUTION_HOST_ID || !switchedOff.has(entry.pairedHostId)
  )
  const dedupedComputers = withoutRelayedTwins(eligible)

  type ResolvedComputer = {
    key: string
    place: BotHomePlace
    hostLabel: string | undefined
    bots: readonly PhoneBot[]
    needsYou: Readonly<Record<string, number>>
    statusByBotId: ReadonlyMap<string, BotRowStatus> | undefined
  }

  const computers: ResolvedComputer[] = []
  let hasFallbackHostDirect = false

  for (const entry of dedupedComputers) {
    if (entry.answer.kind !== 'bots' || !entry.answer.enabled) {
      continue
    }
    const isDirect = entry.executionHost === LOCAL_EXECUTION_HOST_ID
    if (fallbackLocal && isDirect && entry.pairedHostId === fallbackLocal.hostId) {
      hasFallbackHostDirect = true
    }
    const hostLabel = isDirect
      ? hostNamesById.get(entry.pairedHostId)
      : entry.serverLabel || hostNamesById.get(entry.pairedHostId)
    computers.push({
      key: entry.key,
      place: { pairedHostId: entry.pairedHostId, executionHost: entry.executionHost },
      hostLabel,
      bots: entry.answer.bots,
      needsYou: entry.answer.needsYou,
      statusByBotId: statusByKey?.get(entry.key)
    })
  }

  if (fallbackLocal && !hasFallbackHostDirect && fallbackLocal.bots.length > 0) {
    const key = hostBotsKey(fallbackLocal.hostId)
    computers.push({
      key,
      place: { pairedHostId: fallbackLocal.hostId, executionHost: LOCAL_EXECUTION_HOST_ID },
      hostLabel: hostNamesById.get(fallbackLocal.hostId),
      bots: fallbackLocal.bots,
      needsYou: fallbackLocal.needsYou ?? {},
      statusByBotId: fallbackLocal.statusByBotId ?? statusByKey?.get(key)
    })
  }

  // Process direct computers before relayed ones so direct routes win even if installationId was absent.
  computers.sort((a, b) => {
    const aDirect = a.place.executionHost === LOCAL_EXECUTION_HOST_ID ? 0 : 1
    const bDirect = b.place.executionHost === LOCAL_EXECUTION_HOST_ID ? 0 : 1
    return aDirect - bDirect
  })

  const nonEmptyComputers = computers.filter((computer) => computer.bots.length > 0)
  const multipleMachines = nonEmptyComputers.length > 1
  const seenBotKeys = new Set<string>()
  const sources: BackSwitcherBotSource[] = []

  for (const computer of nonEmptyComputers) {
    const isForeignOrRelayed =
      computer.place.executionHost !== LOCAL_EXECUTION_HOST_ID ||
      (currentHostId !== undefined && computer.place.pairedHostId !== currentHostId)
    const showLabel = multipleMachines || isForeignOrRelayed
    for (const bot of computer.bots) {
      const identityKey = `${bot.id}\n${bot.folderWorkspaceId}`
      if (seenBotKeys.has(identityKey)) {
        continue
      }
      seenBotKeys.add(identityKey)
      sources.push({
        bot,
        place: computer.place,
        ...(showLabel && computer.hostLabel ? { hostLabel: computer.hostLabel } : {}),
        status: computer.statusByBotId?.get(bot.id) ?? null,
        needsYouCount: computer.needsYou[bot.id] ?? 0
      })
    }
  }

  return sources
}

/** Merges live host-scoped bot reads with the native app's multi-host mirrored snapshot so
 *  embedded session pages still see bots on every other paired machine with zero duplicates. */
export function mergeBackSwitcherBots(
  liveBots: readonly BackSwitcherBotSource[],
  snapshotBots: readonly BackSwitcherBotSource[],
  currentHostId?: string
): BackSwitcherBotSource[] {
  if (snapshotBots.length === 0) {
    return [...liveBots]
  }
  const byIdentity = new Map<string, { source: BackSwitcherBotSource; isLive: boolean }>()
  const hostLabelByPlace = new Map<string, string>()

  const consider = (source: BackSwitcherBotSource, isLive: boolean) => {
    const placeKey = `${source.place.pairedHostId}\n${source.place.executionHost}`
    if (source.hostLabel && !hostLabelByPlace.has(placeKey)) {
      hostLabelByPlace.set(placeKey, source.hostLabel)
    }
    const key = `${source.bot.id}\n${source.bot.folderWorkspaceId}`
    const existing = byIdentity.get(key)
    if (!existing) {
      byIdentity.set(key, { source, isLive })
      return
    }
    const nextDirect = source.place.executionHost === LOCAL_EXECUTION_HOST_ID
    const prevDirect = existing.source.place.executionHost === LOCAL_EXECUTION_HOST_ID
    // Direct pairing always outranks a relayed twin; otherwise live beats snapshot.
    if ((nextDirect && !prevDirect) || (nextDirect === prevDirect && isLive && !existing.isLive)) {
      const preservedLabel = source.hostLabel ?? existing.source.hostLabel
      byIdentity.set(key, {
        source: preservedLabel ? { ...source, hostLabel: preservedLabel } : source,
        isLive
      })
    } else if (!existing.source.hostLabel && source.hostLabel) {
      byIdentity.set(key, {
        source: { ...existing.source, hostLabel: source.hostLabel },
        isLive: existing.isLive
      })
    }
  }

  for (const source of liveBots) {
    consider(source, true)
  }
  for (const source of snapshotBots) {
    consider(source, false)
  }

  const merged = [...byIdentity.values()].map((entry) => entry.source)
  const distinctPlaces = new Set(
    merged.map((entry) => `${entry.place.pairedHostId}\n${entry.place.executionHost}`)
  )
  const multipleMachines = distinctPlaces.size > 1

  return merged.map((entry) => {
    const placeKey = `${entry.place.pairedHostId}\n${entry.place.executionHost}`
    const label = entry.hostLabel ?? hostLabelByPlace.get(placeKey)
    const isForeignOrRelayed =
      entry.place.executionHost !== LOCAL_EXECUTION_HOST_ID ||
      (currentHostId !== undefined && entry.place.pairedHostId !== currentHostId)
    if (label && (multipleMachines || isForeignOrRelayed)) {
      return entry.hostLabel === label ? entry : { ...entry, hostLabel: label }
    }
    return entry
  })
}
