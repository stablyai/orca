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
  dropOtherChatFiles,
  keepChatFile,
  lendKeptChatFile
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { ChatMoveIdentity } from '#shared/rpc-contract/chat-move/chat-move-params'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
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
  localCopy?: true
) {
  const { file, label, agent, worktree, options, name, cut, botMove } = params
  const { targetSessionId, installationId, sessionId } = params
  requireStructuredAgentAudience(ctx, agent)
  const caller = structuredCallerFor(ctx)
  const runtime = ctx.runtime
  const input = { sessionId: targetSessionId, worktree, agent, options, randomUuid: randomUUID }
  const { envelope } = structuredAgentSessionCreateParams(input)
  const prepared = await prepareStructuredAgentSessionCreateForWorktree({
    runtime,
    ensureHost: async () => host,
    caller,
    agent,
    worktree,
    options,
    envelope,
    atRest: true,
    userConversationName: name
  })
  const movedFrom = { installationId, sessionId, label, cut }
  prepared.attachParams.move = { file, localCopy, movedFrom }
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
const keeping = new Map<string, Promise<void>>()

/** Keeps a bot's chat for when the bot is here. One that could not be installed then is refused now. */
export async function keepBotChat(ctx: RpcContext, host: Host, chat: BotChat): Promise<void> {
  const { botMove, file, sessionId, installationId } = chat
  if (!botMove) {
    throw new Error('chat_move_changed')
  }
  const { arrivals } = ctx.runtime.parts.bots.records
  const database = host.deps.journalDatabase
  // One at a time per move: each ends with the files its record names, and no other.
  await runKeyedSerializedOperation(keeping, botMove, async () => {
    try {
      const kept = await arrivals.chatsOf(botMove)
      if (!kept.some((earlier) => earlier.file.id === file.id)) {
        await keepChatFile(database, botMove, { file, sessionId, installationId })
      }
      await arrivals.keepChat(botMove, chat)
    } finally {
      await dropOtherChatFiles(database.stateDirectory, botMove, await arrivals.chatsOf(botMove))
    }
  })
}

/** Installs a kept chat in the bot's home, or finds that an earlier, cut try did. */
export async function installBotChat(ctx: RpcContext, chat: BotChat, worktree: string) {
  const host = await requireInstalledStructuredHost(ctx)
  const { store, journalDatabase } = host.deps
  const identity = ChatMoveIdentity.strip().parse(chat)
  const answer = () =>
    host.serialize(chat.targetSessionId, () => store.moveChat({ action: 'decision', identity }))
  if ((await answer()) === 'arrived') {
    return
  }
  await lendKeptChatFile(journalDatabase.stateDirectory, chat.botMove ?? '', chat.file)
  const result = await installChat(ctx, host, { ...chat, worktree })
  if (!result.ok && (await answer()) !== 'arrived') {
    throw new Error(result.refusal.code)
  }
}

export async function dropOtherBotChats(ctx: RpcContext, botMove: string, chats: BotChat[]) {
  const { stateDirectory } = (await requireInstalledStructuredHost(ctx)).deps.journalDatabase
  await dropOtherChatFiles(stateDirectory, botMove, chats)
}
