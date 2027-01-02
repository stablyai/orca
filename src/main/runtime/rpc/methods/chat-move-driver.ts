import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import type { ChatMoveCut } from '#shared/native-chat/chat-move-reason'
import type { ChatMoveIdentity } from '#shared/rpc-contract/chat-move/chat-move-params'
import {
  ChatMoveStepReply,
  type ChatMoveStartParams,
  type ChatMoveResult,
  type ChatMoveStep
} from '#shared/rpc-contract/chat-move/chat-move-start'
import { track } from '../../../telemetry/client'
import { MoveGitError } from '../../../workspaces/chat-move/move-git'
import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../../updater/lifecycle/chat-move-install-hold'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import type { RpcContext } from '../core'
import { checkBothHosts } from './chat-move-check'
import { readMove, withRemoteHost } from './chat-move-remote'
import { transferStep, withChatTransfer, type Arrival, type Packed } from './chat-move-transfer'

type Local = (
  ctx: RpcContext,
  step: ChatMoveStep,
  signal: AbortSignal
) => Promise<ChatMoveStepReply>
type Checked = Extract<Awaited<ReturnType<typeof checkBothHosts>>, { source: unknown }>
const queue = new Map<string, Promise<void>>()
const moving = new Map<string, Promise<ChatMoveResult>>()
const failed = (reason: ChatMoveResult['reason']): ChatMoveResult => ({ state: 'failed', reason })

export async function startMove(
  ctx: RpcContext,
  params: ChatMoveStartParams,
  signal: AbortSignal,
  local: Local
) {
  const { from, to, sessionId } = params
  if (ctx.caller?.kind !== 'desktop' || !!from === !!to) {
    return failed('unsupported')
  }
  const key = JSON.stringify([from, sessionId])
  const running = moving.get(key)
  if (running) {
    // Two windows asking where one chat is get one answer.
    return params.action === 'start' ? failed('busy') : running
  }
  const { promise, resolve } = Promise.withResolvers<ChatMoveResult>()
  moving.set(key, promise)
  const attempt = { id: randomUUID(), working: false }
  try {
    const result = await runKeyedSerializedOperation(
      queue,
      'desktop',
      async (): Promise<ChatMoveResult> => {
        const here = await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot())
        let completed: ChatMoveResult | undefined
        const answer = await withRemoteHost((from ?? to)!, here, signal, async (remote, active) => {
          // From before the stop: an update in between would leave the chat stopped.
          completed = await holdChatMoveInstall(attempt.id, () =>
            drive(ctx, params, active, local, attempt, here, remote).finally(() =>
              releaseChatMoveInstall(attempt.id)
            )
          )
          return completed
        })
        if ('state' in answer) {
          return answer
        }
        return (
          completed ??
          (params.action === 'start'
            ? failed(answer.reason)
            : { state: 'locked', reason: answer.reason })
        )
      }
    )
    if (params.action !== 'resolve') {
      track('chat_move_result', {
        result: result.state,
        reason: result.reason ?? null,
        direction: from ? 'from' : 'to',
        working: attempt.working
      })
    }
    resolve(result)
    return result
  } finally {
    moving.delete(key)
    resolve(failed('invalid'))
  }
}

/** Sends a step to either computer. The source keeps the chat stopped while its stop stays open. */
function steps(ctx: RpcContext, signal: AbortSignal, local: Local) {
  let close: (() => void) | undefined
  const call = async (env: string | null, step: ChatMoveStep): Promise<ChatMoveStepReply> => {
    const active =
      step.action === 'stop' || step.action === 'lock' ? signal : new AbortController().signal
    try {
      if (!env) {
        return await local(ctx, step, active)
      }
      const hold = step.action === 'stop' || (step.action === 'finish' && step.retry)
      return await readMove(
        env,
        'chatMove.step',
        step,
        ChatMoveStepReply,
        active,
        hold ? (stop) => (close = stop) : undefined
      )
    } catch (error) {
      return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
    }
  }
  return { call, close: () => close?.() }
}

/** Locks the original, then creates the chat on the other computer. */
async function handOver(
  call: ReturnType<typeof steps>['call'],
  { from, to, sourceLabel, targetLabel }: ChatMoveStartParams,
  identity: ChatMoveIdentity,
  { source, target }: Checked,
  packed: Packed,
  arrival: Arrival | null
): Promise<{ reply: ChatMoveStepReply; cut?: ChatMoveCut }> {
  const lock = await call(from, {
    action: 'lock',
    ...identity,
    label: targetLabel,
    proof: packed.proof,
    commit: packed.bundle?.commit
  })
  if (!('state' in lock) || lock.state !== 'locked') {
    return { reply: 'reason' in lock ? lock : { reason: 'changed' } }
  }
  const { cut } = lock
  const reply = await call(to, {
    action: 'create',
    ...identity,
    label: sourceLabel,
    file: packed.file,
    agent: source.agent,
    options: target.options,
    name: source.name,
    worktree: `id:${arrival?.workspaceId ?? FLOATING_TERMINAL_WORKTREE_ID}`,
    cut: target.automatic ? cut : undefined
  })
  return { reply, cut }
}

async function drive(
  ctx: RpcContext,
  params: ChatMoveStartParams,
  signal: AbortSignal,
  local: Local,
  attempt: { id: string; working: boolean },
  here: string,
  remote: string
): Promise<ChatMoveResult> {
  const { from, to, sessionId, action } = params
  const targetSessionId = attempt.id
  let retryStop: ChatMoveIdentity | undefined
  const { call, close } = steps(ctx, signal, local)
  let locked: ChatMoveIdentity | undefined
  const uncertain = (reason: ChatMoveResult['reason']): ChatMoveResult => ({
    state: 'locked',
    identity: locked,
    reason
  })
  const broken = (error: unknown) =>
    locked
      ? uncertain('offline')
      : failed(
          signal.aborted ? 'cancelled' : error instanceof MoveGitError ? error.reason : 'invalid'
        )
  async function settle(identity: ChatMoveIdentity, reply: ChatMoveStepReply, retry = false) {
    if ('reason' in reply) {
      return uncertain(reply.reason)
    }
    if (!('answer' in reply) || !isDeepStrictEqual(reply.identity, identity)) {
      return uncertain('wrong-host')
    }
    if (reply.answer === 'absent') {
      return uncertain('absent')
    }
    const done = await call(from, {
      action: 'finish',
      ...reply.identity,
      answer: reply.answer,
      retry: retry && reply.answer === 'cancelled' ? targetSessionId : undefined
    })
    if (!('state' in done) || (done.state !== 'moved' && done.state !== 'released')) {
      return uncertain('reason' in done ? done.reason : 'invalid')
    }
    locked = undefined
    if (done.retryFailure) {
      return { ...failed(done.retryFailure), outcome: done.outcome }
    }
    if (retry && done.state === 'released') {
      retryStop = { ...identity, targetSessionId }
      attempt.working = !!done.cut
    }
    return { state: done.state, identity, outcome: done.outcome ?? reply.outcome }
  }
  async function recover(identity: ChatMoveIdentity) {
    let reply = await call(to, { action: 'decision', ...identity })
    if ('answer' in reply && reply.answer === 'absent' && action !== 'resolve') {
      reply = await call(to, { action: 'cancel', ...identity })
    }
    return settle(identity, reply, action === 'retry')
  }
  try {
    signal.throwIfAborted()
    if (action !== 'start') {
      const found = await call(from, {
        action: 'inspect',
        sessionId,
        installationId: from ? remote : here
      })
      if ('state' in found && found.state === 'released') {
        return { state: 'released' }
      }
      // Only the whole bot's answer says where its chats are.
      if ('identity' in found && found.identity.botMove) {
        return uncertain('unsupported')
      }
      // The source checked the rest: a lock names the one computer it goes to.
      if (!('identity' in found) || found.identity.targetInstallationId !== (to ? remote : here)) {
        return uncertain('reason' in found ? found.reason : 'wrong-host')
      }
      locked = found.identity
      const result = await recover(locked)
      if (!retryStop) {
        return result
      }
    }
    const checked = await checkBothHosts(
      ctx,
      { from, to, sessionId, trial: true },
      { local: here, remote },
      signal
    )
    if (!('source' in checked)) {
      return failed('reason' in checked ? checked.reason : 'invalid')
    }
    const { source, target } = checked
    attempt.working ||= source.working
    const identity = {
      sessionId,
      installationId: source.installationId,
      targetInstallationId: target.installationId,
      targetSessionId
    }
    if (!retryStop) {
      const stop = await call(from, {
        action: 'stop',
        ...identity,
        confirm: !!params.confirmCommands
      })
      if (!('state' in stop) || stop.state !== 'stopped') {
        return failed('reason' in stop ? stop.reason : 'changed')
      }
    }
    retryStop = undefined
    let result: ChatMoveResult
    try {
      const { project, held, repoId } = target
      const transfer = await withChatTransfer<ChatMoveResult>(
        transferStep.bind(null, ctx),
        identity,
        { from, to, project, held, repoId },
        signal,
        async (packed, arrival) => {
          signal.throwIfAborted()
          locked = identity
          const { reply, cut } = await handOver(call, params, identity, checked, packed, arrival)
          const final = await settle(identity, reply)
          if (final.state !== 'moved') {
            return final
          }
          return {
            ...final,
            branch: arrival?.branch,
            plainFiles: arrival?.plainFiles,
            modelChanged: target.modelChanged,
            outcome: cut && !target.automatic ? 'manual' : final.outcome
          }
        }
      )
      result = 'state' in transfer ? transfer : failed(transfer.reason)
    } catch (error) {
      result = broken(error)
    }
    const end = await call(from, { action: 'end', ...identity })
    if (
      'state' in end &&
      end.state === 'ended' &&
      result.state !== 'moved' &&
      result.state !== 'released'
    ) {
      result = { ...failed(result.reason ?? 'changed'), outcome: end.outcome }
    }
    return result
  } catch (error) {
    return broken(error)
  } finally {
    if (retryStop) {
      await call(from, { ...retryStop, action: 'end' })
    }
    close()
  }
}
