import { createHash, randomUUID } from 'node:crypto'
import { structuredAgentSessionCreateParams } from '#shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { callerTabPerson } from '../../../bots/team-share/teammate-rules'
import { chatAuthorOf } from '../../../bots/team-share/bot-share-chats'
import {
  requireInstalledStructuredHost,
  structuredCallerFor,
  requireStructuredAgentAudience
} from './structured-sessions/creation/structured-agent-session-gate'
import {
  prepareStructuredAgentSessionCreateForWorktree,
  commitStructuredAgentSessionCreate
} from './structured-sessions/creation/structured-agent-session-create'
import { rename } from 'node:fs/promises'
import type { z } from 'zod'
import type { ChatMoveStep } from '#shared/rpc-contract/chat-move/chat-move-start'
import type { ChatMoveCreateParams } from '#shared/rpc-contract/chat-move/chat-move-params'
import { readAgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { structuredAgentSessionImmediatePermission } from '../../../native-chat/agent-session-wire/options/structured-agent-session-launch-permission'
import {
  packChat,
  chatMovePath,
  discardChatFile,
  holdTransfer,
  lendChatFile,
  takeChatFile
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { ChatMoveIdentity } from '#shared/rpc-contract/chat-move/chat-move-params'
import type { MovedItemIds } from '../../../bots/items/bot-moved-items'
import type { RpcContext } from '../core'

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

export async function copyMovedChat(
  ctx: RpcContext,
  { sessionId, targetSessionId }: Extract<ChatMoveStep, { action: 'copy' }>,
  signal: AbortSignal
) {
  const host = await requireInstalledStructuredHost(ctx, sessionId)
  return host.serialize(sessionId, async () => {
    const { store, journalDatabase: db } = host.deps
    const record = store.getConversation(sessionId)
    const move = store.chatMove(sessionId)
    if (!record || move?.targetSessionId !== targetSessionId) {
      throw new Error('chat_move_changed')
    }
    // One independent chat per move, even when two windows ask or a reply is lost.
    // A deleted copy's id, or that of one that moved on, is never used again.
    let id = ''
    for (let made = 0; !id || store.deletedChats.hasSession(id) || store.chatMove(id); made++) {
      const key = JSON.stringify([sessionId, targetSessionId, ...(made ? [made] : [])])
      id = `copy-${createHash('sha256').update(key).digest('hex')}`
    }
    if (store.getRecord(id)) {
      return id
    }
    const { file } = await packChat(db, sessionId, move.installationId, signal)
    try {
      const root = db.stateDirectory
      const inPath = chatMovePath(root, file, 'in')
      return await holdTransfer(inPath, async () => {
        await rename(chatMovePath(root, file, 'out'), inPath)
        signal.throwIfAborted()
        const mode = structuredAgentSessionImmediatePermission(host.deps, record)
        const options = readAgentSessionExecutionOptions(record.options)
        const params = {
          ...move,
          targetSessionId: id,
          file,
          cut: undefined,
          agent: record.provider,
          name: record.conversationName,
          worktree: `id:${record.location.workspaceId}`,
          options: mode ? { ...options, permissionMode: mode } : (options ?? undefined)
        }
        const result = await installChat(ctx, host, params, true)
        if (!result.ok) {
          throw new Error('chat_move_failed')
        }
        return id
      })
    } finally {
      await discardChatFile(db.stateDirectory, file)
    }
  })
}

export async function installChat(
  ctx: RpcContext,
  host: Host,
  params: z.infer<typeof ChatMoveCreateParams>,
  localCopy?: true,
  items?: MovedItemIds
) {
  const { file, label, agent, worktree, options, name, cut, botMove } = params
  const { targetSessionId, installationId, sessionId, copy } = params
  requireStructuredAgentAudience(ctx, agent)
  const caller = structuredCallerFor(ctx)
  const runtime = ctx.runtime
  const input = { sessionId: targetSessionId, worktree, agent, options, randomUuid: randomUUID }
  const prepared = await prepareStructuredAgentSessionCreateForWorktree({
    runtime,
    ensureHost: async () => host,
    caller,
    ...structuredAgentSessionCreateParams({
      ...input,
      ...(options?.model ? { optionsMode: 'replace-model-selection' } : {})
    }),
    atRest: true,
    userConversationName: name
  })
  const movedFrom = { installationId, sessionId, label, cut, copy }
  prepared.attachParams.move = { file, localCopy, movedFrom, items, botMove }
  return commitStructuredAgentSessionCreate({
    runtime,
    caller,
    prepared,
    activate: false,
    // A bot's chats bring their own list and whom they act for.
    ...(botMove
      ? { person: 'no-one' as const }
      : {
          person: callerTabPerson(ctx.callerScope),
          stampsActsFor: true,
          author: chatAuthorOf(ctx.callerScope)
        })
  })
}

type BotChat = z.infer<typeof ChatMoveCreateParams>

/** Keeps a bot's chat for when the bot is here. One that could not be installed then is refused now. */
export async function keepBotChat(ctx: RpcContext, host: Host, chat: BotChat): Promise<void> {
  const { botMove, copy, file, sessionId, installationId } = chat
  if (!botMove || !copy) {
    throw new Error('chat_move_changed')
  }
  const { journalDatabase } = host.deps
  await ctx.runtime.parts.bots.records.arrivals.keepChat(botMove, chat, (to) =>
    takeChatFile(journalDatabase, { file, sessionId, installationId }, to)
  )
}

/** Installs a kept chat in the bot's home, or finds that an earlier, cut try did. */
export async function installBotChat(
  ctx: RpcContext,
  chat: BotChat,
  from: string,
  worktree: string
) {
  const host = await requireInstalledStructuredHost(ctx)
  const { store, journalDatabase } = host.deps
  const identity = ChatMoveIdentity.strip().parse(chat)
  const answer = () =>
    host.serialize(chat.targetSessionId, () => store.moveChat({ action: 'decision', identity }))
  if ((await answer()) === 'arrived') {
    return
  }
  const { botMove } = chat
  const kept = botMove ? await ctx.runtime.parts.bots.botItems.existingStore(false) : null
  const items = botMove ? await kept?.movedItemIds(botMove) : null
  await lendChatFile(journalDatabase.stateDirectory, chat.file, from)
  const result = await installChat(ctx, host, { ...chat, worktree }, undefined, items ?? undefined)
  if (!result.ok && (await answer()) !== 'arrived') {
    throw new Error(result.refusal.code)
  }
}
