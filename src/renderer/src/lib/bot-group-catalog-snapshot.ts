// Each listed host's last group list, held apart from bot-group-catalog so store code can read it without importing the store.
import type { BotGroup } from '../../../shared/bots/groups/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { readBotHostIds } from './bot-catalog-snapshot'
import { keepBotHostList, readKeptBotHostList } from './bot-host-kept-lists'
import { createListenerSet } from '../../../shared/collections/listener-set'

const byHost = new Map<ExecutionHostId, readonly BotGroup[]>()
const offerGenerationsByHost = new Map<ExecutionHostId, Readonly<Record<string, number>>>()
const offerGenerationsTruncatedByHost = new Set<ExecutionHostId>()
const offerGenerationEpochs = new Map<ExecutionHostId, number>()
const livePublishedHosts = new Set<ExecutionHostId>()
let listedHostIds: readonly ExecutionHostId[] = []
let groups: readonly BotGroup[] = []
const listeners = createListenerSet()

/** Every group names the host that listed it; a host stores `local` for its own groups. */
function stamp(hostId: ExecutionHostId, next: readonly BotGroup[]): readonly BotGroup[] {
  return next.every((group) => group.hostId === hostId)
    ? next
    : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stored type names only the host's own `local`; the listing host is the truth here.
      next.map((group) => ({ ...group, hostId }) as BotGroup)
}

/** A group a host answered with, stamped with that host, as its listing would. */
export function stampBotGroupHost(hostId: ExecutionHostId, group: BotGroup): BotGroup {
  return stamp(hostId, [group])[0]
}

function sameHostIds(a: readonly ExecutionHostId[], b: readonly ExecutionHostId[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

function reflatten(): void {
  const hostIds = readBotHostIds()
  listedHostIds = hostIds
  // Always return a fresh array reference so useSyncExternalStore re-renders on generation-only updates.
  groups =
    hostIds.length === 1
      ? [...(byHost.get(hostIds[0]) ?? [])]
      : hostIds.flatMap((id) => byHost.get(id) ?? [])
  listeners.notify()
}

function sameStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) {
    return true
  }
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((value, index) => value === b[index])
  )
}

function sameMembers(a: BotGroup['members'], b: BotGroup['members']): boolean {
  return (
    a === b ||
    (Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every(
        (member, index) =>
          member?.botId === b[index]?.botId &&
          member?.sessionId === b[index]?.sessionId &&
          member?.stoppedThroughSequence === b[index]?.stoppedThroughSequence
      ))
  )
}

function sameRemoteMembers(a: BotGroup['remoteMembers'], b: BotGroup['remoteMembers']): boolean {
  if (a === b) {
    return true
  }
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every(
      (member, index) =>
        member?.environmentId === b[index]?.environmentId &&
        member?.botId === b[index]?.botId &&
        member?.chatSessionId === b[index]?.chatSessionId &&
        member?.computer === b[index]?.computer &&
        member?.joinedAfter === b[index]?.joinedAfter &&
        member?.name === b[index]?.name &&
        member?.avatar === b[index]?.avatar &&
        member?.avatarColor === b[index]?.avatarColor &&
        member?.avatarOutfit === b[index]?.avatarOutfit &&
        member?.agent === b[index]?.agent
    )
  )
}

function sameThreads(a: BotGroup['threads'], b: BotGroup['threads']): boolean {
  if (a === b) {
    return true
  }
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every(
      (thread, index) =>
        thread?.id === b[index]?.id &&
        thread?.createdAt === b[index]?.createdAt &&
        thread?.title === b[index]?.title &&
        sameMembers(thread.members, b[index].members) &&
        sameStrings(thread.formerSessionIds, b[index].formerSessionIds)
    )
  )
}

function sameReplyMode(a: BotGroup['replyMode'], b: BotGroup['replyMode']): boolean {
  if (!a || !b || a.kind !== b.kind) {
    return false
  }
  return a.kind !== 'bot' || (b.kind === 'bot' && a.botId === b.botId)
}

function sameBotGroup(a: BotGroup, b: BotGroup): boolean {
  return (
    a === b ||
    (a.id === b.id &&
      a.revision === b.revision &&
      a.hostId === b.hostId &&
      a.name === b.name &&
      a.folder === b.folder &&
      a.folderWorkspaceId === b.folderWorkspaceId &&
      a.createdAt === b.createdAt &&
      a.fromOfferId === b.fromOfferId &&
      a.sidebarOrder === b.sidebarOrder &&
      a.latest?.at === b.latest?.at &&
      a.latest?.text === b.latest?.text &&
      a.latest?.authorName === b.latest?.authorName &&
      sameReplyMode(a.replyMode, b.replyMode) &&
      sameMembers(a.members, b.members) &&
      sameRemoteMembers(a.remoteMembers, b.remoteMembers) &&
      sameStrings(a.formerSessionIds, b.formerSessionIds) &&
      sameThreads(a.threads, b.threads))
  )
}

function sameOfferGenerations(
  a: Readonly<Record<string, number>> | undefined,
  b: Readonly<Record<string, number>> | undefined
): boolean {
  if (a === b) {
    return true
  }
  const aEntries = a ? Object.entries(a) : []
  const bEntries = b ? Object.entries(b) : []
  return aEntries.length === bEntries.length && aEntries.every(([id, gen]) => b?.[id] === gen)
}

function botGroupsUnchanged(previous: readonly BotGroup[], next: readonly BotGroup[]): boolean {
  return (
    previous === next ||
    (previous.length === next.length &&
      previous.every((group, index) => sameBotGroup(group, next[index])))
  )
}

export function publishBotGroups(
  next: readonly BotGroup[],
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID,
  nextOfferGenerations?: Readonly<Record<string, number>>,
  nextOfferGenerationsTruncated?: boolean
): void {
  const stamped = stamp(hostId, next)
  const previous = byHost.get(hostId)
  const prevTruncated = offerGenerationsTruncatedByHost.has(hostId)
  const truncatedUnchanged =
    nextOfferGenerationsTruncated === undefined || prevTruncated === nextOfferGenerationsTruncated
  const generationsUnchanged =
    nextOfferGenerations === undefined ||
    (sameOfferGenerations(offerGenerationsByHost.get(hostId), nextOfferGenerations) &&
      truncatedUnchanged)
  if (
    livePublishedHosts.has(hostId) &&
    previous &&
    botGroupsUnchanged(previous, stamped) &&
    generationsUnchanged
  ) {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      const kept = readKeptBotHostList(hostId)
      if (!kept || !botGroupsUnchanged(stamp(hostId, kept.groups), stamped)) {
        keepBotHostList(hostId, { groups: next })
      }
    }
    if (!sameHostIds(readBotHostIds(), listedHostIds)) {
      reflatten()
    }
    return
  }
  livePublishedHosts.add(hostId)
  byHost.set(hostId, stamped)
  if (nextOfferGenerations !== undefined) {
    offerGenerationEpochs.set(hostId, (offerGenerationEpochs.get(hostId) ?? 0) + 1)
    if (Object.keys(nextOfferGenerations).length > 0) {
      offerGenerationsByHost.set(hostId, nextOfferGenerations)
    } else {
      offerGenerationsByHost.delete(hostId)
    }
    if (nextOfferGenerationsTruncated) {
      offerGenerationsTruncatedByHost.add(hostId)
    } else {
      offerGenerationsTruncatedByHost.delete(hostId)
    }
  }
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    keepBotHostList(hostId, { groups: next })
  }
  reflatten()
}

/** Monotonic epoch bumped whenever an authoritative bulk generation list is published or dropped. */
export function readBotGroupOfferGenerationEpoch(hostId: ExecutionHostId): number {
  return offerGenerationEpochs.get(hostId) ?? 0
}

/** Merge a single offer's resolved generation; returns false when discarded because a newer bulk list landed since `startedEpoch`. */
export function recordBotGroupOfferGeneration(
  hostId: ExecutionHostId,
  offerId: string,
  generation: number,
  startedEpoch?: number
): boolean {
  if (startedEpoch !== undefined && readBotGroupOfferGenerationEpoch(hostId) !== startedEpoch) {
    return false
  }
  const current = offerGenerationsByHost.get(hostId)
  if (current?.[offerId] === generation) {
    return true
  }
  offerGenerationEpochs.set(hostId, (offerGenerationEpochs.get(hostId) ?? 0) + 1)
  offerGenerationsByHost.set(hostId, { ...current, [offerId]: generation })
  reflatten()
  return true
}

/** A group its host just created is part of that host's answered list, even before the next read. */
export function publishCreatedBotGroup(group: BotGroup): void {
  const listed = byHost.get(group.hostId)
  if (
    livePublishedHosts.has(group.hostId) &&
    listed &&
    !listed.some((entry) => entry.id === group.id)
  ) {
    publishBotGroups([...listed, group], group.hostId)
  }
}

/** Follows the listed hosts: a dropped host's groups go with it; a server first listed starts from its kept groups. */
export function retainListedBotGroupHosts(): void {
  const hostIds = readBotHostIds()
  const listed = new Set(hostIds)
  const dropped = [...byHost.keys()].filter((hostId) => !listed.has(hostId))
  const seeded = [...listed].flatMap((hostId) => {
    const kept = byHost.has(hostId) ? null : readKeptBotHostList(hostId)
    return kept && kept.groups.length > 0 ? [[hostId, kept.groups] as const] : []
  })
  if (dropped.length === 0 && seeded.length === 0 && sameHostIds(hostIds, listedHostIds)) {
    return
  }
  for (const hostId of dropped) {
    byHost.delete(hostId)
    offerGenerationsByHost.delete(hostId)
    offerGenerationsTruncatedByHost.delete(hostId)
    offerGenerationEpochs.delete(hostId)
    livePublishedHosts.delete(hostId)
  }
  for (const [hostId, groups] of seeded) {
    byHost.set(hostId, stamp(hostId, groups))
  }
  reflatten()
}

/** True once this host has answered with a live group list (not merely seeded from its kept cache). */
export function readBotGroupHostListed(hostId: ExecutionHostId): boolean {
  return livePublishedHosts.has(hostId)
}

/** An empty list is a known answer; undefined means this host has yet to answer. */
export function readBotGroupsOnHost(hostId: ExecutionHostId): readonly BotGroup[] | undefined {
  return byHost.get(hostId)
}

/** The current server-side generation for an offer card; undefined before any live list answers or when omitted from a truncated bulk list. */
export function readKnownBotGroupOfferGeneration(
  hostId: ExecutionHostId,
  offerId: string
): number | undefined {
  const known = offerGenerationsByHost.get(hostId)?.[offerId]
  if (known !== undefined) {
    return known
  }
  if (!livePublishedHosts.has(hostId) || offerGenerationsTruncatedByHost.has(hostId)) {
    return undefined
  }
  return 1
}

/** The current server-side generation for an offer card; defaults to 1 before any delete/reopen. */
export function readBotGroupOfferGeneration(hostId: ExecutionHostId, offerId: string): number {
  return offerGenerationsByHost.get(hostId)?.[offerId] ?? 1
}

/** Every listed host's groups. */
export function readBotGroups(): readonly BotGroup[] {
  return groups
}

export const subscribeToBotGroupChanges = listeners.subscribe
