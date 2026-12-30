import { ChatMoveTransferParams } from '#shared/rpc-contract/chat-move/chat-move-transfer'
import { transferStep } from './chat-move-transfer'
import { ChatMoveCheckParams } from '#shared/rpc-contract/chat-move/chat-move-check'
import { checkChatMove, hasUnreadMoveMail, sourceRefusal } from './chat-move-check'
import { bindStructuredAgentSessionStream } from './structured-sessions/subscriptions/structured-agent-session-status-stream'
import { randomUUID } from 'node:crypto'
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
import {
  ChatMoveCreateParams,
  ChatMoveIdentity,
  ChatMoveLockParams,
  ChatMoveFinishParams,
  ChatMoveDiscardParams,
  ChatMovePackParams,
  ChatMoveReadParams,
  ChatMoveStageParams
} from '#shared/rpc-contract/chat-move/chat-move-params'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import {
  discardChatFile,
  packChat,
  readChatChunk,
  stageChatChunk
} from '../../../native-chat/agent-session-journal/forks/chat-move-file'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../core'
import { isPersonCaller } from './orchestration/access/worker-approval-access'

async function forPerson<T>(ctx: RpcContext, run: () => Promise<T>) {
  if (ctx.plugin || !isPersonCaller(ctx)) {
    throw new Error('chat_move_refused')
  }
  try {
    return await run()
  } catch (error) {
    if (
      error instanceof Error &&
      ['chat_move_too_large', 'chat_move_busy', 'chat_move_changed'].includes(error.message)
    ) {
      throw new Error(error.message)
    }
    throw new Error('chat_move_failed')
  }
}

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>
async function checkSource(ctx: RpcContext, host: Host, sessionId: string) {
  if (await sourceRefusal(ctx, host, sessionId)) {
    throw new Error('chat_move_busy')
  }
  return () => hasUnreadMoveMail(ctx, sessionId)
}

async function moveHost(ctx: RpcContext, identity: ChatMoveIdentity, side: 'source' | 'target') {
  const local = await loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData'))
  if (
    identity.installationId === identity.targetInstallationId ||
    (side === 'source' ? identity.installationId : identity.targetInstallationId) !== local
  ) {
    throw new Error('chat_move_wrong_host')
  }
  return requireInstalledStructuredHost(ctx, side === 'source' ? identity.sessionId : undefined)
}

async function targetAnswer(host: Host, identity: ChatMoveIdentity, action: 'decision' | 'cancel') {
  return host.serialize(identity.targetSessionId, async () => {
    const answer = await host.deps.store.moveChat({ action, identity })
    if (answer !== 'arrived' && answer !== 'cancelled' && answer !== 'absent') {
      throw new Error('chat_move_failed')
    }
    return answer
  })
}

function streamMove(
  ctx: RpcContext,
  emit: (result: unknown) => void,
  run: (signal: AbortSignal) => Promise<unknown>
) {
  return forPerson(ctx, async () => {
    const controller = new AbortController()
    const stream = bindStructuredAgentSessionStream(ctx, `chatMove:${randomUUID()}`, () =>
      controller.abort()
    )
    try {
      if (stream.isClosed()) {
        return
      }
      emit('checking')
      const result = await run(controller.signal)
      if (!stream.isClosed() && isPersonCaller(ctx) && !ctx.plugin) {
        emit(result)
      }
    } finally {
      stream.close()
    }
  })
}

export const CHAT_MOVE_METHODS = [
  defineStreamingMethod({
    name: 'chatMove.check',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveCheckParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => checkChatMove(ctx, params, signal))
  }),
  defineStreamingMethod({
    name: 'chatMove.transfer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveTransferParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => transferStep(ctx, params, signal))
  }),
  defineMethod({
    name: 'chatMove.lock',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveLockParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { proof, label, ...identity } = params
        const host = await moveHost(ctx, identity, 'source')
        const { sessionId } = identity
        return host.serialize(sessionId, async () => {
          const lock = () => host.deps.store.moveChat({ action: 'lock', identity, proof, label })
          const state = host.deps.store.chatMove(sessionId)
            ? await lock()
            : await host.withClosedMoveJournal(sessionId, async () => {
                const hasUnreadMail = await checkSource(ctx, host, sessionId)
                const saved = await lock()
                // Mail can land while the journal worker saves the lock.
                if (saved === 'locked' && hasUnreadMail()) {
                  const released = await host.deps.store.moveChat({ action: 'release', identity })
                  if (released !== 'released') {
                    throw new Error('chat_move_changed')
                  }
                  throw new Error('chat_move_busy')
                }
                return saved
              })
          if (state !== 'locked' && state !== 'moved') {
            throw new Error('chat_move_changed')
          }
          return { state }
        })
      })
  }),
  defineMethod({
    name: 'chatMove.finish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveFinishParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { answer, ...identity } = params
        const host = await moveHost(ctx, identity, 'source')
        return host.serialize(identity.sessionId, async () => {
          const { sessionId } = identity
          const finish = () =>
            host.deps.store.moveChat({
              action: answer === 'cancelled' ? 'release' : 'finish',
              identity
            })
          const state =
            answer === 'cancelled' &&
            host.hasSession(sessionId) &&
            host.deps.store.chatMove(sessionId)?.state === 'locked'
              ? await host.withClosedMoveJournal(sessionId, finish)
              : await finish()
          if (state !== 'released' && state !== 'moved') {
            throw new Error('chat_move_changed')
          }
          return { state }
        })
      })
  }),
  defineMethod({
    name: 'chatMove.decision',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveIdentity,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const host = await moveHost(ctx, params, 'target')
        return { ...params, answer: await targetAnswer(host, params, 'decision') }
      })
  }),
  defineMethod({
    name: 'chatMove.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveIdentity,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const host = await moveHost(ctx, params, 'target')
        return { ...params, answer: await targetAnswer(host, params, 'cancel') }
      })
  }),
  defineMethod({
    name: 'chatMove.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveCreateParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { file, label, agent, worktree, options, name, ...identity } = params
        const host = await moveHost(ctx, identity, 'target')
        const answer = await targetAnswer(host, identity, 'decision')
        if (answer !== 'absent') {
          return { ...identity, answer }
        }
        requireStructuredAgentAudience(ctx, agent)
        const caller = structuredCallerFor(ctx)
        const runtime = ctx.runtime
        const { envelope } = structuredAgentSessionCreateParams({
          sessionId: identity.targetSessionId,
          worktree,
          agent,
          options,
          randomUuid: randomUUID
        })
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
        const { installationId, sessionId } = identity
        prepared.attachParams.move = { file, movedFrom: { installationId, sessionId, label } }
        await commitStructuredAgentSessionCreate({
          runtime,
          caller,
          prepared,
          activate: false,
          person: callerTabPerson(ctx.callerScope),
          stampsActsFor: true,
          author: chatAuthorOf(ctx.callerScope)
        })
        const final = await targetAnswer(host, identity, 'decision')
        if (final === 'absent') {
          throw new Error('chat_move_failed')
        }
        return { ...identity, answer: final }
      })
  }),
  defineMethod({
    name: 'chatMove.pack',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMovePackParams,
    handler: ({ sessionId }, ctx) =>
      forPerson(ctx, async () => {
        const host = await requireInstalledStructuredHost(ctx, sessionId)
        await checkSource(ctx, host, sessionId)
        return packChat(
          host.deps.journalDatabase,
          sessionId,
          await loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData'))
        )
      })
  }),
  defineMethod({
    name: 'chatMove.readChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveReadParams,
    handler: ({ file, offset }, ctx) =>
      forPerson(ctx, async () =>
        readChatChunk(
          (await requireInstalledStructuredHost(ctx)).deps.journalDatabase.stateDirectory,
          file,
          offset
        )
      )
  }),
  defineMethod({
    name: 'chatMove.stageChunk',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStageParams,
    handler: ({ file, offset, data }, ctx) =>
      forPerson(ctx, async () =>
        stageChatChunk(
          (await requireInstalledStructuredHost(ctx)).deps.journalDatabase.stateDirectory,
          file,
          offset,
          data
        )
      )
  }),
  defineMethod({
    name: 'chatMove.discard',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveDiscardParams,
    handler: ({ file }, ctx) =>
      forPerson(ctx, async () => {
        const { stateDirectory } = (await requireInstalledStructuredHost(ctx)).deps.journalDatabase
        await discardChatFile(stateDirectory, file)
        return {}
      })
  })
]
