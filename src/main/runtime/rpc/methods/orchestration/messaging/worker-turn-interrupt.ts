import { assertBotGroupSessionAccess } from '../../../../../bots/bot-group-session-access'
import { WORKER_INTERRUPT_MINIMUM_MS } from '../../../../../native-chat/agent-session-wire/termination/structured-worker-turn-interrupt'
import { ORDERED_WORK_READ_MS } from '../../../../../native-chat/agent-session-wire/observations/structured-agent-session-read-work'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { shouldIgnoreInterruptIntent } from '../../../../../../shared/agent-status/lifecycle/agent-interrupt-intent'
import { hookRowAgentPhase } from '../../../../../../shared/agent-status/lifecycle/agent-transitions'
import { delayUnlessAborted } from '../../../../../../shared/concurrency/abort-aware-delay'
import { withTimeoutResult } from '../../../../../../shared/concurrency/promise-timeout-fallback'
import { NATIVE_CHAT_QUESTION_STEP_MS } from '../../../../../../shared/native-chat/input/questions/native-chat-answer-stepping'
import {
  isNativeChatSupportedAgent,
  nativeChatStopSendsSecondEscape
} from '../../../../../../shared/native-chat/native-chat-agent-support'
import type { WorkerInterruptReceipt } from '../../../../../../shared/orchestration/workers/worker-interrupt-send'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import { structuredPointerCallerKey } from '../../../../orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host'
import { mintAgentSessionOperationId } from '../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { structuredMailboxCustody } from '../../../../orchestration/mailbox/routing/structured-session-mail-target'
import { selectLatestAgentStatusRow } from '../../../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { ensureSessionWorkerRecords } from '../worker/observation/session-worker-observation'

const INTERRUPT_TIMEOUT_MS = 10_000
const INTERRUPT_AND_WAKE_TIMEOUT_MS = 20_000
const activeInterrupts = new WeakMap<OrchestrationDb, Set<string>>()

const IDLE: WorkerInterruptReceipt = {
  state: 'idle',
  message: 'Orca found no active turn to interrupt. The message was sent normally.'
}
const INTERRUPTED: WorkerInterruptReceipt = {
  state: 'interrupted',
  message:
    'Ended the current turn. The worker and its edits are kept, and the message is queued for its next turn.'
}

class WorkerInterruptRefusal extends OrchestrationError {
  constructor(readonly reason: string) {
    super(
      'invalid_argument',
      `${reason} Use orca orchestration send --to dispatch:<id> without --interrupt to queue a message, or orca orchestration worker-show --dispatch <id> to check the worker.`
    )
  }
}

export function refuseWorkerInterrupt(reason: string): OrchestrationError {
  return new WorkerInterruptRefusal(reason)
}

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

type InterruptTurn = (
  signal: AbortSignal,
  remainingMs: () => number
) => Promise<WorkerInterruptReceipt>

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
    const { dispatch: current } = activeDispatch(db, dispatchId)
    if (
      current.assignee_handle !== dispatch.assignee_handle ||
      current.assignee_pane_key !== dispatch.assignee_pane_key ||
      current.process_incarnation !== dispatch.process_incarnation
    ) {
      throw refuseWorkerInterrupt('The worker changed before its turn could be interrupted.')
    }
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
  const work = await host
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
                receipt = unconfirmedWorkerInterrupt(dispatchId, outcome.message)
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

function unconfirmedWorkerInterrupt(dispatchId: string, detail: string): WorkerInterruptReceipt {
  return {
    state: 'unconfirmed',
    message: `The message was saved. ${detail} Check the worker with orca orchestration worker-show --dispatch ${dispatchId}.`
  }
}

function prepareTerminalInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  requireCurrent: () => void
): InterruptTurn | null {
  requireCurrent()
  const { dispatch, assignee } = activeDispatch(db, dispatchId)
  if (runtime.sleptAgentHandleForPane(dispatch.assignee_pane_key) === assignee) {
    return null
  }
  const processCurrent = (target: string) => {
    const paneKey = runtime.getLiveTerminalPaneKey(target)
    return (
      paneKey !== null &&
      db.isDispatchProcessCurrent({
        dispatchId,
        paneKey,
        processIncarnation: runtime.getTerminalProcessIncarnation(target)
      })
    )
  }
  // The bound pane can remint its handle without inventorying terminals or worktrees.
  const handle = processCurrent(assignee)
    ? assignee
    : dispatch.assignee_pane_key && runtime.getTerminalHandleForPaneKey(dispatch.assignee_pane_key)
  if (!handle || !processCurrent(handle)) {
    throw refuseWorkerInterrupt('Orca could not verify the running terminal worker.')
  }
  const verdict = runtime.getTerminalLivenessVerdict(handle)
  if (verdict && verdict.status !== 'live') {
    throw refuseWorkerInterrupt('Orca could not verify the running terminal worker.')
  }
  const paneKey = runtime.getTerminalPaneKey(handle)
  const handles = new Set([handle, assignee])
  const status = () =>
    paneKey
      ? selectLatestAgentStatusRow({
          handles,
          paneKey,
          hookRows: runtime.getAgentStatusRowsForPane(paneKey)
        })
      : null
  const turn = status()
  if (!turn || turn.structuredHost || turn.restoredUnconfirmed) {
    throw refuseWorkerInterrupt('Orca could not verify the terminal worker’s current turn.')
  }
  const phase = hookRowAgentPhase(turn)
  if (phase === 'done' || phase === 'rest') {
    return null
  }
  if (
    !isNativeChatSupportedAgent(turn.agentType) ||
    shouldIgnoreInterruptIntent(turn.agentType, 'plain-escape')
  ) {
    throw refuseWorkerInterrupt('Orca cannot safely interrupt this terminal agent.')
  }
  return async (signal) => {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(INTERRUPT_TIMEOUT_MS)])
    const writeEscape = async (): Promise<boolean> => {
      const written = await runtime
        .sendTerminalAgentInterrupt(handle, {
          inputKind: 'orchestration',
          signal: timeout,
          requireWriteSettlement: true,
          beforeWrite: () => {
            requireCurrent()
            if (!processCurrent(handle)) {
              throw refuseWorkerInterrupt('The terminal process changed before the interrupt.')
            }
            const current = status()
            const currentPhase = current && hookRowAgentPhase(current)
            if (currentPhase === 'done' || currentPhase === 'rest') {
              throw new IdleBeforeTerminalInterrupt()
            }
            if (
              !current ||
              current.agentType !== turn.agentType ||
              current.turnStartedAt !== turn.turnStartedAt ||
              (current.state !== 'working' &&
                current.state !== 'blocked' &&
                current.state !== 'waiting') ||
              (turn.turnStartedAt === undefined &&
                (current.stateStartedAt !== turn.stateStartedAt || current.state !== turn.state))
            ) {
              throw refuseWorkerInterrupt(
                'The terminal worker’s turn changed before the interrupt.'
              )
            }
          }
        })
        .catch((error: unknown) => {
          if (error instanceof IdleBeforeTerminalInterrupt) {
            return null
          }
          throw error
        })
      if (!written) {
        return false
      }
      if (!written.accepted || written.bytesWritten === 0) {
        throw refuseWorkerInterrupt(
          'Orca could not confirm the interrupt reached the terminal worker.'
        )
      }
      return true
    }
    if (!(await writeEscape())) {
      return IDLE
    }
    if (nativeChatStopSendsSecondEscape(turn.agentType)) {
      await delayUnlessAborted(NATIVE_CHAT_QUESTION_STEP_MS, timeout)
      const current = status()
      const currentPhase = current && hookRowAgentPhase(current)
      if (currentPhase === 'working' || currentPhase === 'needs-you') {
        await writeEscape()
      }
    }
    const settled = await runtime
      .waitForTerminal(handle, {
        condition: 'tui-idle',
        timeoutMs: INTERRUPT_TIMEOUT_MS,
        signal: timeout
      })
      .catch(() => null)
    const currentStart = status()?.turnStartedAt
    const nextTurnBegan =
      currentStart !== undefined && currentStart > (turn.turnStartedAt ?? turn.stateStartedAt)
    if ((!settled?.satisfied && !nextTurnBegan) || !processCurrent(handle)) {
      throw refuseWorkerInterrupt('Orca could not confirm the terminal worker’s turn ended.')
    }
    return INTERRUPTED
  }
}

class IdleBeforeTerminalInterrupt extends Error {}
