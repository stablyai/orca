import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import { createHash } from 'node:crypto'
import type { Bot } from '../../../../shared/bot-types'
import type { RpcContext } from '../core'
import {
  readAgentSessionRecordStore,
  resolveLineageRunningSession
} from '../../orchestration/addressing/session-lineage/structured-session-lineage'
import { botFallback } from '../../../../shared/bots/bot-avatar-fallback'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { readBotChatsNow } from './bots-chats'
export function targets(
  { runtime }: RpcContext,
  only?: string,
  seat?: { bot: string; room?: string }
) {
  const store = readAgentSessionRecordStore()
  const roster = runtime.bots.list()
  const groups = runtimeBotGroups(runtime).store
  // A batch owns the bot-default lane. Read only its known group on each guard.
  const membership = only && !seat ? groups.memberOf(only) : null
  const roomId = seat?.room?.split('/')[0] ?? membership?.group.id
  const owner =
    seat?.bot ??
    (only &&
      (membership?.member.botId ??
        botOfHomeWorkspace(roster, store?.getRecord?.(only)?.location.workspaceId)?.id))
  const bots = owner ? roster.filter((bot) => bot.id === owner) : roster
  // A post belongs to its member before native admission, including during crash recovery.
  // Read reservations again on each mutation guard, even if the session fence hasn't moved.
  const reserved = new Set(groups.pending(only).map(({ turn }) => turn.sessionId))
  const projects = new Map(
    runtime.listProjects().map((project) => [project.id, project.displayName])
  )
  function row(bot: Bot, id: string, scope: 'home' | 'side' | 'group', room?: string) {
    const live = resolveLineageRunningSession(store, id)
    if (live.kind !== 'here' || (only && only !== live.sessionId)) {
      return []
    }
    const { sessionId, record } = live
    if (scope === 'group' && sessionId !== id) {
      return []
    }
    const picked = record.stagedTargetSelection
    const options = picked ? picked.options : record.options
    const current = {
      agent: picked?.agent ?? record.provider,
      model: options?.model,
      effort: options?.effort
    }
    const state =
      bot.paused ||
      reserved.has(sessionId) ||
      record.lastTurn?.state === 'open' ||
      (record.conversationCommand &&
        (record.conversationCommand.phase !== 'committed' ||
          record.conversationCommand.state !== 'completed')) ||
      record.ownerObservation.handoffStage ||
      record.ownerObservation.claimStatus === 'conflicted'
        ? 'busy'
        : 'idle'
    const fence = record.currentFence
    const revision = createHash('sha256')
      .update(
        JSON.stringify([
          sessionId,
          bot.id,
          bot.projectId,
          scope,
          room,
          record.provider,
          record.options,
          picked,
          fence,
          record.updatedAt,
          state
        ])
      )
      .digest('hex')
    return [
      {
        id: sessionId,
        bot: bot.id,
        name: bot.name,
        defaults: {
          agent: bot.agent,
          model: bot.launch?.model,
          effort: bot.launch?.options?.effort
        },
        avatar: botFallback(bot),
        projectName: bot.projectId ? projects.get(bot.projectId) : undefined,
        project: bot.projectId,
        scope,
        room,
        current,
        state,
        revision,
        fence,
        active: record.provider
      }
    ]
  }
  const candidates = roomId
    ? []
    : bots.flatMap((bot) =>
        readBotChatsNow(runtime, bot, null, false, only).flatMap((chat) =>
          chat.homeOf && chat.homeOf !== 'owner'
            ? []
            : row(bot, chat.id, chat.home ? 'home' : 'side')
        )
      )
  const roomNames = new Map<string, string>()
  const rooms = only ? (roomId ? [groups.get(roomId)] : []) : groups.list()
  for (const group of rooms) {
    for (const thread of [group, ...(group.threads ?? [])]) {
      const key = `${group.id}/${thread.id}`
      roomNames.set(
        key,
        thread === group
          ? group.name
          : [
              group.name,
              ('title' in thread && thread.title) ||
                String((group.threads ?? []).findIndex((t) => t.id === thread.id) + 1)
            ].join(' · ')
      )
      for (const member of thread.members) {
        if (only && member.sessionId !== only) {
          continue
        }
        const bot = bots.find((b) => b.id === member.botId)
        if (bot) {
          candidates.push(...row(bot, member.sessionId, 'group', key))
        }
      }
    }
  }
  // Group members also appear in the bot's folder history. Only their room owns the target.
  const members = new Set(candidates.filter((c) => c.scope === 'group').map((c) => c.id))
  const chats = candidates.filter((c) => c.scope !== 'side' || !members.has(c.id))
  const revisions = new Map(
    bots.map((bot) => [
      bot.id,
      createHash('sha256')
        .update(
          JSON.stringify([
            bot.agent,
            bot.launch,
            bot.chatSessionId,
            chats
              .filter((c) => c.bot === bot.id)
              .map((c) => c.revision)
              .sort()
          ])
        )
        .digest('hex')
    ])
  )
  return chats.map((chat) => ({
    botRevision: revisions.get(chat.bot),
    ...chat,
    roomName: chat.room ? roomNames.get(chat.room) : undefined
  }))
}
