import type { Bot } from '../../shared/bot-types'
import {
  botGroupRoomMembers,
  type BotGroup,
  type BotGroupMember,
  type BotGroupMessage
} from '../../shared/bots/bot-group'
import { indexFrozenBotGroupJournal } from './bot-group-frozen-turn-items'
import type { BotGroupSessionLocation } from '../../shared/bots/bot-group-transcript'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionPinnedLaunchDirectory } from '../runtime/agent-session/records/agent-session-record-launch-directory'
import { requireStructuredHost } from './bot-chat-session'
import { publishMembershipRevocation } from './bot-group-membership-revocation'
import type { BotGroupRuntime } from './bot-group-runtime'
import { handOverMemberChatRuns, stopMemberChat } from './bot-mail-chat'
import {
  MAX_RETIREMENT_ATTEMPTS,
  RETIREMENT_WAIT_TIMEOUT_MS,
  waitBounded
} from './bot-session-tabs'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

/** Reads persisted session workspace/launch directories so frozen or hidden turns resolve links without status-feed activity. */
export function readBotGroupSessionLocations(
  bots: readonly Pick<Bot, 'id' | 'folderWorkspaceId'>[],
  group: Pick<BotGroup, 'members'>,
  messages: readonly Pick<BotGroupMessage, 'turns'>[]
): Record<string, BotGroupSessionLocation> | undefined {
  const store = getStructuredAgentSessionHost()?.deps.store
  if (!store) {
    return undefined
  }
  const locations: Record<string, BotGroupSessionLocation> = {}
  const botById = new Map(bots.map((bot) => [bot.id, bot]))
  const recordLocation = (sessionId: string, botId: string) => {
    if (locations[sessionId]) {
      return
    }
    const record = store.getConversation(sessionId)
    if (record) {
      const launchDirectory = agentSessionPinnedLaunchDirectory(record)
      locations[sessionId] = {
        workspaceId: record.location.workspaceId,
        ...(launchDirectory ? { launchDirectory } : {})
      }
      return
    }
    const bot = botById.get(botId)
    if (bot) {
      locations[sessionId] = { workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
    }
  }
  for (const member of group.members) {
    recordLocation(member.sessionId, member.botId)
  }
  for (const message of messages) {
    for (const turn of message.turns) {
      recordLocation(turn.sessionId, turn.botId)
    }
  }
  return Object.keys(locations).length > 0 ? locations : undefined
}

const pendingGroupSessionCloses = new Map<string, { member: BotGroupMember; attempts: number }>()
let groupRetryTimer: ReturnType<typeof setTimeout> | null = null

function recordFailedGroupSessionClose(runtime: OrcaRuntimeService, member: BotGroupMember): void {
  const attempts = (pendingGroupSessionCloses.get(member.sessionId)?.attempts ?? 0) + 1
  if (attempts >= MAX_RETIREMENT_ATTEMPTS) {
    pendingGroupSessionCloses.delete(member.sessionId)
    return
  }
  pendingGroupSessionCloses.set(member.sessionId, { member, attempts })
  if (groupRetryTimer) {
    return
  }
  groupRetryTimer = setTimeout(() => {
    groupRetryTimer = null
    const pending = [...pendingGroupSessionCloses.values()]
    void Promise.allSettled(
      pending.map(async (entry) => {
        if (await stopSingleGroupSession(runtime, entry.member)) {
          await handOverMemberChatRuns(runtime, entry.member).catch(() => undefined)
        }
      })
    )
  }, 1_000)
  groupRetryTimer.unref?.()
}

async function stopSingleGroupSession(
  runtime: OrcaRuntimeService,
  member: BotGroupMember
): Promise<boolean> {
  try {
    let reason: string | undefined
    const settled = await waitBounded(
      (async () => {
        const closed = await stopMemberChat(runtime, member)
        reason = closed.reason
        if (closed.stopped) {
          return true
        }
        return closed.whenStartEnds ? closed.whenStartEnds.catch(() => false) : false
      })(),
      RETIREMENT_WAIT_TIMEOUT_MS
    )
    if (settled) {
      pendingGroupSessionCloses.delete(member.sessionId)
      return true
    }
    console.warn('[bots] group member session failed to settle on close', {
      sessionId: member.sessionId,
      botId: member.botId,
      reason
    })
  } catch (error) {
    console.warn('[bots] closing group member session failed', {
      sessionId: member.sessionId,
      botId: member.botId,
      error
    })
  }
  recordFailedGroupSessionClose(runtime, member)
  return false
}

async function stopBotGroupSessions(
  groups: BotGroupRuntime,
  sessions: readonly BotGroupMember[]
): Promise<void> {
  await Promise.allSettled(sessions.map((member) => stopSingleGroupSession(groups.runtime, member)))
}

/** Settled, so one session that will not close never leaves the others open. */
export async function closeBotGroupSessions(
  groups: BotGroupRuntime,
  sessions: readonly BotGroupMember[]
): Promise<void> {
  await stopBotGroupSessions(groups, sessions)
  await Promise.allSettled(sessions.map((member) => handOverMemberChatRuns(groups.runtime, member)))
}

/** Saves `next` as the following revision; members it dropped keep their turns frozen as
 *  they stood, and their sessions close. A default that left falls back to mentions only. */
export async function retireBotGroupMembers(
  groups: BotGroupRuntime,
  next: BotGroup
): Promise<BotGroup> {
  const previous = groups.store.get(next.id)
  const { replyMode } = next
  const group: BotGroup = {
    ...withFormerSessions(previous, next),
    revision: previous.revision + 1,
    replyMode:
      replyMode.kind === 'bot' && !next.members.some((member) => member.botId === replyMode.botId)
        ? { kind: 'mentions' }
        : replyMode
  }
  const kept = new Set(
    botGroupRoomMembers(group)
      .flat()
      .map((member) => member.sessionId)
  )
  const leaving = botGroupRoomMembers(previous)
    .flat()
    .filter((old) => !kept.has(old.sessionId))
  if (leaving.length === 0) {
    groups.store.put(group)
    groups.changed()
    return group
  }
  publishMembershipRevocation(leaving)
  await stopBotGroupSessions(groups, leaving)
  const host = await requireStructuredHost(groups.runtime)
  const frozen = new Map<string, ReturnType<typeof indexFrozenBotGroupJournal>>()
  const messages = groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)
  for (const { sessionId } of leaving) {
    const operationIds = messages.flatMap((message) =>
      message.turns.flatMap((turn) => (turn.sessionId === sessionId ? [turn.operationId] : []))
    )
    const { snapshot } = await (
      await host.journalReads(sessionId)
    ).operationWindow({ operationIds })
    frozen.set(sessionId, indexFrozenBotGroupJournal(snapshot))
  }
  groups.store.transaction(() => {
    groups.store.put(group)
    for (const message of groups.store.messages(group.id, Number.MAX_SAFE_INTEGER)) {
      const retired = message.turns.filter((turn) => frozen.has(turn.sessionId))
      if (retired.length === 0) {
        continue
      }
      groups.store.delivered(retired.map((turn) => turn.operationId))
      groups.store.update({
        ...message,
        turns: message.turns.map((turn) => {
          const read = frozen.get(turn.sessionId)
          return read
            ? {
                ...turn,
                revoked: true,
                frozenItems: read(turn.operationId, turn.workerDispatchIds)
              }
            : turn
        })
      })
    }
  })
  await Promise.allSettled(leaving.map((member) => handOverMemberChatRuns(groups.runtime, member)))
  groups.changed()
  return group
}

/** Each room remembers the sessions that left it, so its Session History rows still open it. */
function withFormerSessions(previous: BotGroup, next: BotGroup): BotGroup {
  type Room = Pick<BotGroup, 'members' | 'formerSessionIds'>
  const remember = <T extends Room>(room: T, before: Room | undefined): T => {
    const left = (before?.members ?? [])
      .map((member) => member.sessionId)
      .filter((sessionId) => !room.members.some((member) => member.sessionId === sessionId))
    return left.length === 0
      ? room
      : { ...room, formerSessionIds: [...(room.formerSessionIds ?? []), ...left] }
  }
  return {
    ...remember(next, previous),
    ...(next.threads && {
      threads: next.threads.map((thread) =>
        remember(
          thread,
          previous.threads?.find((entry) => entry.id === thread.id)
        )
      )
    })
  }
}
