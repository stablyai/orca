import { assertBotGroupSessionAccess } from '../../../../../bots/bot-group-session-access'
import { WORKER_INTERRUPT_MINIMUM_MS } from '../../../../../native-chat/agent-session-wire/termination/structured-worker-turn-interrupt'
import { ORDERED_WORK_READ_MS } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-read-work'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { withTimeoutResult } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import type { WorkerInterruptReceipt } from '../../../../../../shared/orchestration/workers/worker-interrupt-send'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { ensureSessionWorkerRecords } from '../worker/observation/session-worker-observation'
import { prepareTerminalInterrupt } from './terminal-worker-turn-interrupt'
import {
  IDLE,
  INTERRUPTED,
  refuseWorkerInterrupt,
  unconfirmedWorkerInterrupt,
  WorkerInterruptRefusal,
  type InterruptTurn
} from './worker-interrupt-receipts'

const INTERRUPT_AND_WAKE_TIMEOUT_MS = 20_000
const activeInterrupts = new WeakMap<OrchestrationDb, Set<string>>()

function activeDispatch(db: OrchestrationDb, dispatchId: string) {
  const dispatch = db.getDispatchContextById(dispatchId)
  const workerState = db.getWorkerDispatch(dispatchId)?.state
  if (
    dispatch?.status !== 'dispatched' ||
    !dispatch.assignee_handle ||
    (workerState !== undefined && workerState !== 'ready')
  ) {
    throw refuseWorkerInterrupt('Interrupt requires an active worker Dispatch.')
  }
  return { dispatch, assignee: dispatch.assignee_handle }
}

export async function sendWithWorkerInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  { dispatchId, mailbox }: { dispatchId: string; mailbox: string },
  signal: AbortSignal | undefined,
  revalidateSender: (() => string) | undefined,
  waitingForMail: () => boolean,
  send: (interrupt: WorkerInterruptReceipt, deferNudge?: (nudge: () => void) => void) => unknown
): Promise<unknown> {
  const active = activeInterrupts.get(db) ?? new Set<string>()
  if (active.has(dispatchId)) {
    throw refuseWorkerInterrupt('An interrupt for this worker is still in progress.')
  }
  activeInterrupts.set(db, active)
  active.add(dispatchId)
  let inFlight: Promise<unknown> | undefined
  const deadline = performance.now() + INTERRUPT_AND_WAKE_TIMEOUT_MS
  const remaining = () => Math.max(0, deadline - performance.now())
  const waitSeconds = INTERRUPT_AND_WAKE_TIMEOUT_MS / 1_000
  const budget = new AbortController()
  try {
    const preparing = prepareWorkerInterrupt(
      runtime,
      db,
      dispatchId,
      revalidateSender,
      waitingForMail,
      budget.signal
    )
    inFlight = preparing
    const prepared = await withTimeoutResult(
      preparing.then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error })
      ),
      remaining()
    )
    if (!prepared.ok) {
      throw refuseWorkerInterrupt(`Orca could not reach the worker within ${waitSeconds} seconds.`)
    }
    if (!prepared.value.ok) {
      throw prepared.value.error
    }
    const { stop, requireCurrent } = prepared.value.value
    signal?.throwIfAborted()
    requireCurrent()
    if (stop === 'waiting' || waitingForMail()) {
      return send({
        state: 'idle',
        message: 'The worker was already waiting for mail. The message was sent normally.'
      })
    }
    if (!stop) {
      return send(IDLE)
    }
    const unconfirmed = unconfirmedWorkerInterrupt(
      dispatchId,
      `Orca could not confirm the interrupt within ${waitSeconds} seconds.`
    )
    // A lost confirmation or restart must leave mail armed and a replayable receipt.
    if (db.interruptingMailboxes.has(mailbox)) {
      throw refuseWorkerInterrupt('An interrupt for this worker mailbox is still in progress.')
    }
    let wake: (() => void) | undefined
    db.interruptingMailboxes.add(mailbox)
    try {
      const sent = send(unconfirmed, (nudge) => {
        wake = nudge
      })
      const stopping = stop(budget.signal, remaining).catch((error: unknown) =>
        unconfirmedWorkerInterrupt(
          dispatchId,
          error instanceof WorkerInterruptRefusal
            ? error.reason
            : 'Orca could not confirm the interrupt.'
        )
      )
      inFlight = stopping
      const stopped = await withTimeoutResult(stopping, remaining())
      return stopped.ok && typeof sent === 'object' && sent !== null
        ? { ...sent, interrupt: stopped.value }
        : sent
    } finally {
      budget.abort()
      db.interruptingMailboxes.delete(mailbox)
      wake?.()
    }
  } finally {
    budget.abort()
    const release = (): void => {
      active.delete(dispatchId)
    }
    // An unresolved provider Stop still owns its lane after the receipt’s wait ends.
    if (inFlight) {
      void inFlight.then(release, release)
    } else {
      release()
    }
  }
}

async function prepareWorkerInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  revalidateSender: (() => string) | undefined,
  waitingForMail: () => boolean,
  signal: AbortSignal
): Promise<{ stop: InterruptTurn | 'waiting' | null; requireCurrent: () => void }> {
  const { dispatch, assignee } = activeDispatch(db, dispatchId)
  const mailbox = `dispatch:${dispatchId}`
  const requireCurrent = () => {
    revalidateSender?.()
    const target = activeDispatch(db, dispatchId)
    const { dispatch: current } = target
    if (
      current.assignee_handle !== dispatch.assignee_handle ||
      current.assignee_pane_key !== dispatch.assignee_pane_key ||
      current.process_incarnation !== dispatch.process_incarnation
    ) {
      throw refuseWorkerInterrupt('The worker changed before its turn could be interrupted.')
    }
    return target
  }

  await ensureSessionWorkerRecords(runtime, [{ agentTerminalHandle: assignee }])
  signal.throwIfAborted()
  requireCurrent()
  const custody = structuredMailboxCustody(mailbox, db)
  if (custody === 'unverifiable') {
    throw refuseWorkerInterrupt('Orca could not verify which chat owns this Dispatch.')
  }
  if (typeof custody === 'object') {
    assertBotGroupSessionAccess(runtime, custody.sessionId)
  }
  if (waitingForMail()) {
    return { stop: 'waiting', requireCurrent }
  }
  const stop =
    custody === 'elsewhere'
      ? prepareTerminalInterrupt(runtime, db, dispatchId, requireCurrent)
      : await prepareChatInterrupt(
          custody.sessionId,
          dispatchId,
          () => {
            requireCurrent()
            const current = structuredMailboxCustody(mailbox, db)
            if (typeof current !== 'object' || current.sessionId !== custody.sessionId) {
              throw refuseWorkerInterrupt('The worker chat changed before the interrupt.')
            }
          },
          signal
        )
  return { stop, requireCurrent }
}

async function prepareChatInterrupt(
  sessionId: string,
  dispatchId: string,
  requireCurrent: () => void,
  preparationSignal: AbortSignal
): Promise<InterruptTurn | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw refuseWorkerInterrupt('The worker chat host is unavailable.')
  }
  const fence = host.deps.store.getConversation(sessionId)?.currentFence
  const work = await host.reads
    .workerInterruptTurn(sessionId, preparationSignal)
    .catch((error: unknown) => {
      throw refuseWorkerInterrupt(
        error instanceof Error && error.name === 'TimeoutError'
          ? `Orca could not read the current turn within ${ORDERED_WORK_READ_MS / 1_000} second.`
          : 'Orca could not verify the chat worker’s current turn.'
      )
    })
  requireCurrent()
  if (!work) {
    throw refuseWorkerInterrupt('Orca could not verify the chat worker’s current turn.')
  }
  const { turnId } = work
  if (turnId === null) {
    return null
  }

  if (
    fence === undefined ||
    fence === null ||
    host.deps.store.getConversation(sessionId)?.currentFence !== fence
  ) {
    throw refuseWorkerInterrupt('The worker chat has no current provider connection.')
  }
  return async (signal, remainingMs) => {
    requireCurrent()
    let receipt: WorkerInterruptReceipt | undefined
    const result = await host.cancel(
      { callerKey: structuredPointerCallerKey(dispatchId) },
      {
        envelope: {
          sessionId,
          expectedRuntimeFence: fence,
          clientOperationId: mintAgentSessionOperationId(host.deps.now?.() ?? Date.now()),
          payloadFingerprint: structuredAgentSessionPayloadFingerprint({
            method: 'agentSession.cancel',
            sessionId,
            fields: { turnId, workerInterrupt: true }
          })
        },
        turnId,
        workerInterrupt: {
          signal,
          requireCurrent,
          beforeInterrupt: () => {
            signal.throwIfAborted()
            if (remainingMs() < WORKER_INTERRUPT_MINIMUM_MS) {
              const detail = `Orca could not reach the turn with ${WORKER_INTERRUPT_MINIMUM_MS / 1_000} seconds left to interrupt it and verify the result within its ${INTERRUPT_AND_WAKE_TIMEOUT_MS / 1_000}-second wait.`
              receipt = unconfirmedWorkerInterrupt(dispatchId, detail)
              throw new WorkerInterruptRefusal(detail)
            }
            try {
              requireCurrent()
            } catch {
              throw new Error('The worker changed before the interrupt.')
            }
          },
          onResult: (outcome) => {
            switch (outcome.state) {
              case 'settled':
                receipt = INTERRUPTED
                break
              case 'restarting':
                receipt = {
                  state: 'interrupted',
                  message: `Orca couldn’t confirm the turn ended within ${outcome.graceMs / 1_000} seconds. The agent restarts for this message. Its task and edits are kept. Background tasks may have ended.`
                }
                break
              case 'refused':
                receipt ??= unconfirmedWorkerInterrupt(dispatchId, outcome.message)
            }
          }
        }
      }
    )
    if (receipt) {
      return receipt
    }
    if (!result.ok) {
      return unconfirmedWorkerInterrupt(dispatchId, result.refusal.message)
    }
    if (!result.value.cancelled) {
      return IDLE
    }
    throw refuseWorkerInterrupt('Orca could not confirm the chat worker’s turn ended.')
  }
}
