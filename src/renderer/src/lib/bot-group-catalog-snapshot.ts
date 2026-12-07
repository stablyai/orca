// Each listed host's last group list, held apart from bot-group-catalog so store code can read it without importing the store.
import type { BotGroup } from '../../../shared/bots/bot-group'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import { readBotHostIds } from './bot-catalog-snapshot'
import { keepBotHostList, readKeptBotHostList } from './bot-host-kept-lists'

const byHost = new Map<ExecutionHostId, readonly BotGroup[]>()
const livePublishedHosts = new Set<ExecutionHostId>()
let listedHostIds: readonly ExecutionHostId[] = []
let groups: readonly BotGroup[] = []
const listeners = new Set<() => void>()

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
  // One host hands out its own list, so React sees a stable value.
  groups =
    hostIds.length === 1
      ? (byHost.get(hostIds[0]) ?? [])
      : hostIds.flatMap((id) => byHost.get(id) ?? [])
  listeners.forEach((listener) => listener())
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

function sameReplyPreviews(a: BotGroup['replyPreviews'], b: BotGroup['replyPreviews']): boolean {
  if (a === b) {
    return true
  }
  return (
    Array.isArray(a) &&
    Array.isArray(b) &&
    a.length === b.length &&
    a.every((preview, index) => {
      const other = b[index]
      if (
        !other ||
        preview.source !== other.source ||
        preview.botId !== other.botId ||
        preview.messageId !== other.messageId ||
        preview.sequence !== other.sequence ||
        preview.replyMessageId !== other.replyMessageId ||
        preview.text !== other.text ||
        preview.at !== other.at
      ) {
        return false
      }
      return preview.source === 'mail'
        ? other.source === 'mail' &&
            preview.environmentId === other.environmentId &&
            preview.requestId === other.requestId &&
            preview.receivedSequence === other.receivedSequence
        : other.source !== 'mail' && preview.operationId === other.operationId
    })
  )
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
      a.sidebarOrder === b.sidebarOrder &&
      a.latest?.at === b.latest?.at &&
      a.latest?.text === b.latest?.text &&
      a.latest?.authorName === b.latest?.authorName &&
      sameReplyPreviews(a.replyPreviews, b.replyPreviews) &&
      sameReplyMode(a.replyMode, b.replyMode) &&
      sameMembers(a.members, b.members) &&
      sameRemoteMembers(a.remoteMembers, b.remoteMembers) &&
      sameStrings(a.formerSessionIds, b.formerSessionIds) &&
      sameThreads(a.threads, b.threads))
  )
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
  hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): void {
  const stamped = stamp(hostId, next)
  const previous = byHost.get(hostId)
  if (livePublishedHosts.has(hostId) && previous && botGroupsUnchanged(previous, stamped)) {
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
  if (hostId !== LOCAL_EXECUTION_HOST_ID) {
    keepBotHostList(hostId, { groups: next })
  }
  reflatten()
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
    livePublishedHosts.delete(hostId)
  }
  for (const [hostId, groups] of seeded) {
    byHost.set(hostId, stamp(hostId, groups))
  }
  reflatten()
}

/** An empty list is a known answer; undefined means this host has yet to answer. */
export function readBotGroupsOnHost(hostId: ExecutionHostId): readonly BotGroup[] | undefined {
  return byHost.get(hostId)
}

/** Every listed host's groups. */
export function readBotGroups(): readonly BotGroup[] {
  return groups
}

export function subscribeToBotGroupChanges(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
