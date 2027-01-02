import { isDeepStrictEqual } from 'node:util'
import { goOn, stopSource, stopped, type Held } from './chat-move-stop'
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
import {
  chatMoveMailCheck,
  checkChatMove,
  movesWithoutProject,
  moveSourceRepo,
  sourceRefusal
} from './chat-move-check'
import { bindStructuredAgentSessionStream } from './structured-sessions/subscriptions/structured-agent-session-status-stream'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { randomUUID } from 'node:crypto'
import { requireInstalledStructuredHost } from './structured-sessions/creation/structured-agent-session-gate'
import { copyMovedChat, installChat, keepBotChat } from './chat-move-install'
import {
  type ChatMoveCreateParams,
  ChatMoveIdentity
} from '#shared/rpc-contract/chat-move/chat-move-params'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { defineStreamingMethod, type RpcContext } from '../core'
import { botMoveFaultOf } from '../../../bots/move/bot-move-fault'
import { isPersonCaller } from './orchestration/access/worker-approval-access'

export async function forPerson<T>(ctx: RpcContext, run: () => Promise<T>) {
  if (ctx.plugin || !isPersonCaller(ctx)) {
    throw new Error('chat_move_refused')
  }
  try {
    return await run()
  } catch (error) {
    throw new Error('chat_move_failed', { cause: error })
  }
}

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>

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
        target: { ...arrived, sessionId, installationId },
        label: ctx.runtime.parts.host.readMachineName()
      })
    )
    host.publishConversationName(sessionId)
  }
}

/** Saves the lock once the chat is at rest, and says what came in between when it can't. */
function lock(
  ctx: RpcContext,
  host: Host,
  step: Extract<ChatMoveStep, { action: 'lock' }>,
  held: Held,
  signal: AbortSignal
): Promise<ChatMoveStepReply> {
  const identity = ChatMoveIdentity.strip().parse(step)
  const { sessionId } = identity
  const { proof, label } = step
  const { cut } = held
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const hasUnreadMail = chatMoveMailCheck(db, createChatOrcaSessionIdResolver()(sessionId))
  const refused = () => ({ reason: hasUnreadMail() ? 'mail' : 'changed' }) as const
  const save = async (): Promise<ChatMoveStepReply> => {
    const reason = await sourceRefusal(ctx, host, identity)
    if (reason) {
      return { reason }
    }
    if (signal.aborted || held.ending) {
      return { reason: 'cancelled' }
    }
    const { store } = host.deps
    const state = await store.moveChat({ action: 'lock', identity, proof, label, cut })
    if (state !== 'locked') {
      return refused()
    }
    // Mail can land while the journal worker saves the lock.
    if (hasUnreadMail()) {
      if ((await store.moveChat({ action: 'release', identity })) !== 'released') {
        throw new Error('chat_move_failed')
      }
      return { reason: 'mail' }
    }
    host.publishConversationName(sessionId)
    return { state, cut }
  }
  return host.serialize(sessionId, () =>
    host.withClosedMoveJournal(sessionId, save).catch((error: unknown) => {
      if (error instanceof Error && error.message === 'chat_move_busy') {
        return refused()
      }
      throw error
    })
  )
}

function finish(host: Host, identity: ChatMoveIdentity, answer: 'arrived' | 'cancelled') {
  const { sessionId } = identity
  const { store } = host.deps
  return host.serialize(sessionId, async () => {
    const save = () =>
      store.moveChat({ action: answer === 'cancelled' ? 'release' : 'finish', identity })
    const state =
      answer === 'cancelled' &&
      host.hasSession(sessionId) &&
      store.chatMove(sessionId)?.state === 'locked'
        ? await host.withClosedMoveJournal(sessionId, save).catch((error: unknown) => {
            // Saved before its journal failed to open again: nobody would ask once more to let the chat go on.
            if (store.chatMove(sessionId)) {
              throw error
            }
            console.warn('[chat-move] could not open a chat again after its move ended', error)
            return 'released' as const
          })
        : await save()
    if (state !== 'released' && state !== 'moved') {
      throw new Error('chat_move_changed')
    }
    host.publishConversationName(sessionId)
    return state
  })
}

async function create(ctx: RpcContext, host: Host, params: ChatMoveCreateParams) {
  const identity = ChatMoveIdentity.strip().parse(params)
  const answer = await targetAnswer(host, identity, 'decision')
  if (answer !== 'absent') {
    return answer
  }
  await installChat(ctx, host, params)
  const final = await targetAnswer(host, identity, 'decision')
  if (final === 'absent') {
    throw new Error('chat_move_failed')
  }
  return final
}

export function streamMove(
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

/** What a moving bot's chat answers on the new computer until the bot is there, or null. */
async function botChatAnswer(
  ctx: RpcContext,
  host: Awaited<ReturnType<typeof moveHost>>,
  step: Extract<ChatMoveStep, { action: 'create' | 'decision' | 'cancel' }>,
  identity: ChatMoveIdentity
): Promise<ChatMoveStepReply | null> {
  const { botMove } = identity
  if (!botMove) {
    return null
  }
  if (step.action === 'cancel') {
    // It is installed, or given up, with the whole bot.
    return { reason: 'unsupported' }
  }
  if (step.action === 'create') {
    const fault = await botMoveFaultOf(keepBotChat(ctx, host, step))
    return fault ?? { identity, answer: 'absent' }
  }
  // Its chat is here only with the bot; until then the old computer keeps it and asks again.
  const settled = await ctx.runtime.parts.bots.records.arrivals.settled(botMove)
  return settled ? null : { identity, answer: 'absent' }
}

export async function runStep(
  ctx: RpcContext,
  step: ChatMoveStep,
  signal: AbortSignal
): Promise<ChatMoveStepReply> {
  const { sessionId, action } = step
  if (step.action === 'copy') {
    return { copyId: await copyMovedChat(ctx, step, signal) }
  }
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
    const early = await botChatAnswer(ctx, host, step, identity)
    if (early) {
      return early
    }
    const answer =
      step.action === 'create'
        ? await create(ctx, host, step)
        : await targetAnswer(host, identity, step.action)
    const moved =
      answer === 'arrived' && host.deps.store.getRecord(identity.targetSessionId)?.movedFrom
    if (!moved) {
      return { identity, answer }
    }
    await pointOldCopies(ctx, host, identity)
    const outcome = goOn(host, identity.targetSessionId, 'there', moved.cut)
    return { identity, answer, outcome }
  }
  const host = await moveHost(ctx, identity, 'source')
  if (step.action === 'finish') {
    const saved = host.deps.store.chatMove(sessionId)
    const state = await finish(host, identity, step.answer)
    if (state !== 'released' || !saved) {
      return { state }
    }
    const { cut } = saved
    if (!step.retry) {
      return { state, outcome: goOn(host, sessionId, 'here', cut) }
    }
    const stop = { ...identity, targetSessionId: step.retry, confirm: false }
    const { signal } = new AbortController()
    const next = await stopSource(ctx, host, { ...stop, action: 'stop' }, signal, cut).catch(
      () => ({ reason: 'invalid' as const })
    )
    if (!('reason' in next)) {
      return { state, cut }
    }
    const { reason } = next
    const waits = stopped.has(sessionId) || reason === 'agent' || reason === 'commands'
    const outcome = waits ? undefined : goOn(host, sessionId, 'here', cut)
    return { state, retryFailure: reason, outcome }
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
    if (movesWithoutProject(workspaceId, step.botMove) === !!step.commit) {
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
    const save = () => lock(ctx, host, step, held, signal)
    const { departures } = ctx.runtime.parts.bots.records
    return step.botMove
      ? ((await departures.lockChat(step.botMove, save)) ?? { reason: 'cancelled' })
      : save()
  }
  held.locking = commit()
  const reply = await held.locking
  if ('reason' in reply && reply.reason === 'changed') {
    // A newer copy may ask again while the stop still holds.
    held.locking = undefined
  }
  return reply
}

/** The bot stays here, and its chats go on, or it went, and they stay as copies that name their new place.
 *  Every one is tried, and a failure is told at the end. */
export async function endBotChats(
  ctx: RpcContext,
  botMove: string,
  answer: 'arrived' | 'cancelled'
): Promise<void> {
  const { store } = (await requireInstalledStructuredHost(ctx)).deps
  const { signal } = new AbortController()
  const ended = await Promise.allSettled(
    store
      .chatsLockedForBot(botMove)
      .map((chat) =>
        runStep(ctx, { ...ChatMoveIdentity.strip().parse(chat), action: 'finish', answer }, signal)
      )
  )
  const failed = ended.find((each) => each.status === 'rejected')
  if (failed) {
    throw failed.reason
  }
}

export const CHAT_MOVE_METHODS = [
  defineStreamingMethod({
    name: 'chatMove.start',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStartParams,
    handler: (params, ctx, emit) =>
      streamMove(ctx, emit, (signal) => startMove(ctx, params, signal, runStep))
  }),
  defineStreamingMethod({
    name: 'chatMove.step',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ChatMoveStep,
    handler: (params, ctx, emit) => streamMove(ctx, emit, (signal) => runStep(ctx, params, signal))
  }),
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
  })
]
