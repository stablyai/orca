import { finishWorkerMove } from './structured-agent-session-account-move-worker'
import { isDeepStrictEqual as same } from 'node:util'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { commitAccountMove } from '../../../runtime/agent-session/records/agent-session-account-move'

import { structuredAgentSessionHostRestartResumeSurfaces } from '../recovery/structured-agent-session-restart-resume-wiring'
import {
  continuationDeps,
  startStructuredAgentSessionContinuation,
  RestartContinuationSupersededError
} from '../recovery/structured-agent-session-restart-continuation'
import type { StructuredAgentSessionHostContextSource } from './structured-agent-session-host-contexts'
import type { StructuredAgentSessionHost as Host } from './structured-agent-session-host'
import {
  moveTurnState,
  checkMoveWork,
  preserveMoveQueue
} from './structured-agent-session-account-move-queue'
import { moveExitProved } from './structured-agent-session-account-move-exit'
import {
  type AccountMove,
  type WorkerMove,
  stopWriter,
  type Result,
  verifiedSuccessor,
  admitMove,
  moveAuthority as authority,
  workerMoveCurrent,
  moving
} from './structured-agent-session-account-move-transition'

const stale: Result = { outcome: 'superseded' }
const refused: Result = { outcome: 'refused', reason: 'exit-not-proven' }

export async function moveAccount(
  host: Host,
  h: Omit<StructuredAgentSessionHostContextSource, 'eventRecovery'>,
  input: AccountMove
): Promise<Result> {
  const { record, child, turn, facts, accountId, operationId } = input
  const { sessionId: id } = record
  const { sessions, runtimeState: runtime, clientDelivery: client, deps, lifetime } = h
  const { store } = deps
  const read = () => store.getRecord(id)
  const fence = () => store.getConversation(id)?.currentFence ?? null
  const session = sessions.get(id)
  const key = session?.journal ?? record
  const remaining = () => Math.max(0, Math.ceil(input.deadline - Date.now()))
  const cancel = new AbortController()
  const deadline = new AbortController()
  const timer = setTimeout(() => deadline.abort(), remaining())
  let worker: WorkerMove | null | undefined
  const signal = AbortSignal.any([input.signal, lifetime.signal, cancel.signal, deadline.signal])
  let queued = false
  const onSend = (waiting: boolean) => {
    queued = waiting
    if (!waiting) {
      cancel.abort()
    }
  }
  let stopped = false
  let exitProven = false
  const failure = (result: Result): Result =>
    stopped
      ? {
          outcome: 'interrupted-without-resume',
          exitProven,
          reason: exitProven ? 'resume-failed' : 'exit-not-proven'
        }
      : result
  let released: AgentSessionRecord | undefined
  let queue: Exclude<Awaited<ReturnType<typeof checkMoveWork>>, Result> | undefined
  const current = () =>
    moving.get(key)?.cancel === cancel &&
    !signal.aborted &&
    remaining() > 0 &&
    input.current() &&
    workerMoveCurrent(input, deps, worker) &&
    sessions.get(id) === session &&
    !session?.switchCommand &&
    !session?.restartResume &&
    facts.availability.get(accountId) === 'available'
  const quiet = () =>
    current() &&
    !runtime.hasPendingIngress(id) &&
    !runtime.hasDeliveryWork(id) &&
    !runtime.acquireAborts.has(id) &&
    !client.childWorkOpen(id) &&
    !h.tasks.hasPendingAttach(id)
  const unchanged = () =>
    quiet() &&
    same(authority(read()), authority(record)) &&
    input.queue?.stop === session?.journal.stopMarks.revision() &&
    !session?.child?.close &&
    !session?.child?.outcomeLost
  const vacant = () => quiet() && !session?.child && same(authority(read()), authority(released))
  const otherWork = async () => {
    const work = await host.currentWork(id)
    const active = work?.activeTurn()
    return active
      ? active.item.itemId !== turn?.itemId
      : !work || work.working() || !!input.queue?.pending || (current() && !quiet())
  }
  /** Delivery replaces the agent before its next turn. */
  const saveForNextStart = async (): Promise<Result> => {
    const check = () => {
      if (!current() || !same(authority(read()), authority(record))) {
        throw new RestartContinuationSupersededError()
      }
    }
    await commitAccountMove(store, record, { accountId }, check, true)
    return { outcome: 'assigned' }
  }
  const prepare = async (): Promise<Result | undefined> => {
    if (signal.aborted) {
      return stale
    }
    const refusal = admitMove(input, deps, session, worker)
    if (refusal) {
      return refusal
    }
    // A bot may be answering someone elsewhere, so its chats are never stopped.
    if (child && (deps.isBotHome?.(record.location.workspaceId) || (await otherWork()))) {
      return saveForNextStart()
    }
    if (!quiet()) {
      return { outcome: 'refused', reason: 'send-in-progress' }
    }
    if (session) {
      const inspected = await checkMoveWork(host, session.journal, input)
      if ('outcome' in inspected) {
        return inspected
      }
      queue = inspected
    }
    if (!unchanged()) {
      return stale
    }
    if (child) {
      const priorFence = record.lease.runtimeFence
      try {
        if (!(await queue?.hold(priorFence))) {
          return stale
        }
        if (!(await stopWriter(h, input, () => (stopped = unchanged()))) || !stopped) {
          return refused
        }
      } finally {
        if (!stopped) {
          await queue?.rollback(priorFence)
        }
      }
    }
    released = store.requireWritableRecord(id)
    if (
      session?.lastEndedChild?.outcomeLost ||
      !same(record.providerHandleChain, released.providerHandleChain) ||
      !same(record.launchedAccount, released.launchedAccount) ||
      !same(record.pendingAccountMove, released.pendingAccountMove)
    ) {
      return refused
    }
    if (!(await moveExitProved(released, remaining(), record))) {
      // A failed start leaves no proof of the run before it. Any start proves that itself.
      return child ? refused : saveForNextStart()
    }
    exitProven = true
    if (!vacant()) {
      return stale
    }
    if (turn && session) {
      const state = await moveTurnState(session.journal, turn, record.lease.runtimeFence)
      if (state === 'cancellation') {
        return
      }
      if (state !== 'success') {
        return stale
      }
    }
    if (session && ((await host.currentWork(id))?.working() || !(await queue?.unchanged()))) {
      return stale
    }
    const saved = await commitAccountMove(store, released, { accountId }, () => {
      if (!vacant()) {
        throw new RestartContinuationSupersededError()
      }
    })
    if (saved?.accountId !== accountId || saved.launchFence !== record.launchedAccount?.fence) {
      return stale
    }
    await queue?.release(released.lease.runtimeFence, current)
    return { outcome: 'assigned' }
  }
  const execute = async (): Promise<Result> => {
    if (moving.has(key)) {
      return stale
    }
    worker = input.beginChatWorkerMove?.(input)
    if (worker === null) {
      return { outcome: 'refused', reason: 'worker-changed' }
    }
    moving.set(key, { send: onSend, cancel, turn })
    const early = await host.serialize(id, prepare)
    if (early || !session || !released || !turn || !queue) {
      return early?.outcome === 'assigned' ? early : failure(early ?? stale)
    }
    const { journal } = session
    const stop = journal.stopMarks.revision()
    const targetAccount = {
      accountId,
      current: () =>
        current() &&
        journal.stopMarks.revision() === stop &&
        read()?.providerHandleChain.at(-1)?.handle.nativeId ===
          record.providerHandleChain.at(-1)?.handle.nativeId
    }
    const ready = () => vacant() && journal.stopMarks.revision() === stop
    const surfaces = structuredAgentSessionHostRestartResumeSurfaces(host, client, h.now, signal)
    const held = queue
    const options = continuationDeps(
      { ...surfaces, sessions, logger: deps.logger, conversationFence: fence },
      async () =>
        ready() &&
        (await held.unchanged(true)) &&
        (await moveTurnState(journal, turn, record.lease.runtimeFence)) === 'cancellation' &&
        ready(),
      {
        move: {
          targetAccount,
          admitted: () => held.afterAdmission(fence()!),
          expectedContinuationLaunch: {
            runtimeFence: released.lease.runtimeFence,
            launchFence: record.launchedAccount?.fence
          },
          admitting: () => {
            if (!ready()) {
              throw new RestartContinuationSupersededError()
            }
          }
        }
      }
    )
    options.liftRestartHold = async () => {}
    // The person who asked for the move hears of a failure there, not in the conversation.
    options.note = async () => {}
    const started = await startStructuredAgentSessionContinuation(
      options,
      id,
      { accountMove: true },
      operationId
    )
    const verdict =
      'done' in started
        ? started.done
        : ((await started.verdict(signal)) ?? (await started.settleUnanswered()))
    if (verdict.outcome === 'unknown' || verdict.outcome === 'pending') {
      const submission = await journal.reads.submission(operationId)
      if (submission?.handedOverAt === undefined || submission.dispatchState === 'rejected') {
        return failure(stale)
      }
      if (submission.dispatchState !== 'accepted') {
        return {
          outcome: 'interrupted-unconfirmed',
          exitProven: true,
          reason: 'resume-unconfirmed'
        }
      }
    } else if (verdict.outcome !== 'continued') {
      return failure(stale)
    }
    const verified = () => verifiedSuccessor(targetAccount, session, read())
    try {
      await host.serialize(id, async () => {
        if (verified()) {
          await held.release(fence()!, verified)
          queued = false
        }
      })
    } catch (error) {
      deps.logger.warn('releasing waiting messages failed', {
        scope: 'account-move',
        sessionId: id,
        error
      })
    }
    return { outcome: 'continued' }
  }
  try {
    const result = await execute().catch((error: unknown) =>
      failure(error instanceof RestartContinuationSupersededError ? stale : { outcome: 'failed' })
    )
    if (worker) {
      await finishWorkerMove(
        host,
        session,
        input,
        worker,
        result,
        released,
        () =>
          cancel.signal.aborted ||
          input.signal.aborted ||
          lifetime.signal.aborted ||
          sessions.get(id) !== session ||
          !input.current() ||
          runtime.hasPendingIngress(id) ||
          h.tasks.hasPendingAttach(id)
      )
    }
    return result
  } finally {
    clearTimeout(timer)
    if (moving.get(key)?.cancel === cancel) {
      if (stopped && session) {
        await preserveMoveQueue(host, id, session, queued)
      }
      moving.delete(key)
      if (session) {
        host.queued.refresh(id)
      }
    }
  }
}

export type { AccountMove }
