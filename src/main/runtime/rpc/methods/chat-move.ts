import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { isDeepStrictEqual } from 'node:util'
import { stopSource, stopped } from './chat-move-stop'
import {
  ChatMoveStartParams,
  ChatMoveStep,
  type ChatMoveStepReply
} from '#shared/rpc-contract/chat-move/chat-move-start'
import { withMoveGit } from '../../../workspaces/chat-move/move-git'
import { readMoveSnapshot } from '../../../workspaces/chat-move/move-record'
import { snapshot } from '../../../workspaces/chat-move/move-snapshot'
import { startMove } from './chat-move-driver'
import { ChatMoveTransferParams } from '#shared/rpc-contract/chat-move/chat-move-transfer'
import { transferStep } from './chat-move-transfer'
import { ChatMoveCheckParams } from '#shared/rpc-contract/chat-move/chat-move-check'
import { checkChatMove, hasUnreadMoveMail, moveSourceRepo, sourceRefusal } from './chat-move-check'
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

const localInstallation = () =>
  loadOrCreateHostInstallationId(getAppEnvironment().getPath('userData'))

async function moveHost(ctx: RpcContext, identity: ChatMoveIdentity, side: 'source' | 'target') {
  const local = await localInstallation()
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

/** A chat that comes back is a new one: copies left here by earlier moves follow it. */
async function pointOldCopies(ctx: RpcContext, host: Host, arrived: ChatMoveIdentity) {
  for (const copy of host.deps.store.copiesOfMovedChat(arrived.installationId, arrived.sessionId)) {
    const { sessionId, installationId } = copy
    await host.serialize(sessionId, () =>
      host.deps.store.moveChat({
        action: 'point',
        identity: ChatMoveIdentity.strip().parse(copy),
        target: {
          sessionId,
          installationId,
          targetInstallationId: arrived.targetInstallationId,
          targetSessionId: arrived.targetSessionId
        },
        label: ctx.runtime.parts.host.readMachineName()
      })
    )
    host.publishConversationName(sessionId)
  }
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

async function runStep(
  ctx: RpcContext,
  step: ChatMoveStep,
  signal: AbortSignal
): Promise<ChatMoveStepReply> {
  const { sessionId, action } = step
  if (step.action === 'inspect') {
    if (step.installationId !== (await localInstallation())) {
      return { reason: 'wrong-host' }
    }
    const host = await requireInstalledStructuredHost(ctx, sessionId)
    const move = host.deps.store.chatMove(sessionId)
    if (!move && host.deps.store.getRecord(sessionId)) {
      return { state: 'released' }
    }
    if (!move || move.installationId !== step.installationId) {
      return { reason: 'changed' }
    }
    return { state: 'found', identity: ChatMoveIdentity.strip().parse(move) }
  }
  const identity = ChatMoveIdentity.strip().parse(step)
  if (step.action === 'create' || step.action === 'decision' || step.action === 'cancel') {
    const host = await moveHost(ctx, identity, 'target')
    let answer
    if (step.action === 'create') {
      const { action: _, ...params } = step
      answer = (await operations.create.handler(params, ctx)).answer
    } else {
      answer = await targetAnswer(host, identity, step.action)
    }
    if (answer !== 'arrived') {
      return { identity, answer }
    }
    await pointOldCopies(ctx, host, identity)
    const moved = host.deps.store.getRecord(identity.targetSessionId)?.movedFrom
    const outcome = moved
      ? (await host.continueAfterMove(identity.targetSessionId, moved.cut ?? null, 'there')).outcome
      : undefined
    return { identity, answer, outcome }
  }
  const host = await moveHost(ctx, identity, 'source')
  if (step.action === 'finish') {
    const saved = host.deps.store.chatMove(sessionId)
    const { state } = await operations.finish.handler({ ...identity, answer: step.answer }, ctx)
    if (state === 'released' && saved) {
      if (step.retry) {
        const next = await stopSource(
          ctx,
          host,
          { ...identity, action: 'stop', targetSessionId: step.retry, confirm: false },
          new AbortController().signal,
          saved.cut
        )
        if ('reason' in next) {
          const outcome =
            !stopped.has(sessionId) && next.reason !== 'agent' && next.reason !== 'commands'
              ? (await host.continueAfterMove(sessionId, saved.cut ?? null, 'here')).outcome
              : undefined
          return { state, retryFailure: next.reason, outcome }
        }
        return { state, cut: saved.cut }
      }
      const { outcome } = await host.continueAfterMove(sessionId, saved.cut ?? null, 'here')
      return { state, outcome }
    }
    return { state }
  }
  if (step.action === 'stop') {
    return stopSource(ctx, host, step, signal)
  }
  const held = stopped.get(sessionId)
  // The transport can release a stop before the driver hears that the lock failed.
  if (!held && action === 'end' && host.deps.store.getRecord(sessionId)) {
    return { state: 'ended' }
  }
  if (!held || held.id !== step.targetSessionId) {
    return { reason: 'changed' }
  }
  if (step.action === 'end') {
    return held.end()
  }
  if (step.action !== 'lock' || held.locking || held.ending) {
    return { reason: 'busy' }
  }
  const commit = async (): Promise<ChatMoveStepReply> => {
    const { workspaceId } = host.deps.store.requireWritableRecord(sessionId).location
    if (isFloatingWorkspaceId(workspaceId) === !!step.commit) {
      return { reason: 'changed' }
    }
    if (step.commit) {
      const match = await moveSourceRepo(ctx, workspaceId, signal)
      if (match.reason) {
        return { reason: match.reason }
      }
      const cwd = match.tree.path
      const same = await withMoveGit(
        cwd,
        async (git) =>
          isDeepStrictEqual(await readMoveSnapshot(git, step.commit!, cwd), await snapshot(git)),
        signal
      )
      if (!same) {
        return { reason: 'changed' }
      }
    }
    const again = await host.stopForMove(sessionId, held.id)
    if (again.agent === 'unproven') {
      held.cut = undefined
      return { reason: 'agent' }
    }
    if (again.cut && !isDeepStrictEqual(again.cut, held.cut)) {
      held.cut = again.cut
      return { reason: 'changed' }
    }
    if (again.stopped) {
      held.cut = undefined
    }
    if (held.ending) {
      return { reason: 'cancelled' }
    }
    signal.throwIfAborted()
    const { state } = await operations.lock.handler(
      { ...identity, cut: held.cut, proof: step.proof, label: step.label },
      ctx
    )
    return { state, cut: held.cut }
  }
  return (held.locking = commit().catch((error: unknown) => {
    if (
      error instanceof Error &&
      error.message === 'chat_move_changed' &&
      !host.deps.store.chatMove(sessionId)
    ) {
      held.locking = undefined
      return { state: 'stale' } as const
    }
    throw error
  }))
}

const operations = {
  start: defineStreamingMethod({
    name: 'chatMove.start',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStartParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => startMove(ctx, params, signal, runStep))
  }),
  step: defineStreamingMethod({
    name: 'chatMove.step',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStep,
    handler: (params, ctx, emit) => streamMove(ctx, emit, (signal) => runStep(ctx, params, signal))
  }),
  check: defineStreamingMethod({
    name: 'chatMove.check',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveCheckParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => checkChatMove(ctx, params, signal))
  }),
  transfer: defineStreamingMethod({
    name: 'chatMove.transfer',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveTransferParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => transferStep(ctx, params, signal))
  }),
  lock: defineMethod({
    name: 'chatMove.lock',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveLockParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { proof, label, cut, ...identity } = params
        const host = await moveHost(ctx, identity, 'source')
        const { sessionId } = identity
        return host.serialize(sessionId, async () => {
          const lock = () =>
            host.deps.store.moveChat({ action: 'lock', identity, proof, label, cut })
          const state = host.deps.store.chatMove(sessionId)
            ? await lock()
            : await host.withClosedMoveJournal(sessionId, async () => {
                const hasUnreadMail = await checkSource(ctx, host, sessionId)
                if (ctx.signal?.aborted || stopped.get(sessionId)?.ending) {
                  throw new Error('chat_move_changed')
                }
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
          host.publishConversationName(sessionId)
          return { state }
        })
      })
  }),
  finish: defineMethod({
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
          host.publishConversationName(sessionId)
          return { state }
        })
      })
  }),
  decision: defineMethod({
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
  cancel: defineMethod({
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
  create: defineMethod({
    name: 'chatMove.create',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveCreateParams,
    handler: (params, ctx) =>
      forPerson(ctx, async () => {
        const { file, label, agent, worktree, options, name, cut, ...identity } = params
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
        prepared.attachParams.move = { file, movedFrom: { installationId, sessionId, label, cut } }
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
  pack: defineMethod({
    name: 'chatMove.pack',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMovePackParams,
    handler: ({ sessionId }, ctx) =>
      forPerson(ctx, async () => {
        const host = await requireInstalledStructuredHost(ctx, sessionId)
        await checkSource(ctx, host, sessionId)
        return packChat(host.deps.journalDatabase, sessionId, await localInstallation())
      })
  }),
  readChunk: defineMethod({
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
  stageChunk: defineMethod({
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
  discard: defineMethod({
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
}
export const CHAT_MOVE_METHODS = Object.values(operations)
