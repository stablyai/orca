import { assertBotGroupSessionAccess } from '../../../../../bots/bot-group-session-access'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { structuredAgentSessionPayloadFingerprint } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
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
  message: 'The worker had no active turn to interrupt. The message was sent normally.'
}
const INTERRUPTED: WorkerInterruptReceipt = {
  state: 'interrupted',
  message: 'Ended the current turn. The worker and its edits are kept, and the message is queued for its next turn.'
}

export function refuseWorkerInterrupt(reason: string): OrchestrationError {
  return new OrchestrationError(
    'invalid_argument',
    `${reason} Use orca orchestration send --to dispatch:<id> without --interrupt to queue a message, or orca orchestration worker-show --dispatch <id> to check the worker.`
  )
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

type InterruptTurn = () => Promise<boolean>

export async function sendWithWorkerInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  signal: AbortSignal | undefined,
  revalidateSender: (() => string) | undefined,
  waitingForMail: () => boolean,
  send: (
    interrupt: WorkerInterruptReceipt,
    deferNudge?: (nudge: () => void) => void
  ) => unknown
): Promise<unknown> {
  let active = activeInterrupts.get(db)
  if (!active) {
    active = new Set<string>()
    activeInterrupts.set(db, active)
  }
  if (active.has(dispatchId)) {
    throw refuseWorkerInterrupt('An interrupt for this worker is still in progress.')
  }
  active.add(dispatchId)
  try {
    const { stop, requireCurrent } = await prepareWorkerInterrupt(
      runtime,
      db,
      dispatchId,
      revalidateSender
    )
    signal?.throwIfAborted()
    requireCurrent()
    if (!stop) {
      return send(IDLE)
    }
    if (waitingForMail()) {
      return send({
        state: 'idle',
        message: 'The worker was already waiting for mail. The message was sent normally.'
      })
    }
    const unconfirmed: WorkerInterruptReceipt = {
      state: 'unconfirmed',
      message: `The message was saved. Orca could not confirm the interrupt. Check the worker with orca orchestration worker-show --dispatch ${dispatchId}.`
    }
    // A lost confirmation or restart must leave mail armed and a replayable receipt.
    let wake: (() => void) | undefined
    const sent = send(unconfirmed, (nudge) => {
      wake = nudge
    })
    try {
      const stopped = await withTimeoutResult(stop(), INTERRUPT_AND_WAKE_TIMEOUT_MS)
      return stopped.ok && typeof sent === 'object' && sent !== null
        ? { ...sent, interrupt: stopped.value ? INTERRUPTED : IDLE }
        : sent
    } finally {
      wake?.()
    }
  } finally {
    active.delete(dispatchId)
  }
}

async function prepareWorkerInterrupt(
  runtime: OrcaRuntimeService,
  db: OrchestrationDb,
  dispatchId: string,
  revalidateSender: (() => string) | undefined
): Promise<{ stop: InterruptTurn | null; requireCurrent: () => void }> {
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
  requireCurrent()
  const custody = structuredMailboxCustody(mailbox, db)
  if (custody === 'unverifiable') {
    throw refuseWorkerInterrupt('Orca could not verify which chat owns this Dispatch.')
  }
  if (typeof custody === 'object') {
    assertBotGroupSessionAccess(runtime, custody.sessionId)
  }
  const stop =
    custody === 'elsewhere'
      ? prepareTerminalInterrupt(runtime, db, dispatchId, requireCurrent)
      : await prepareChatInterrupt(custody.sessionId, dispatchId, () => {
          requireCurrent()
          const current = structuredMailboxCustody(mailbox, db)
          if (typeof current !== 'object' || current.sessionId !== custody.sessionId) {
            throw refuseWorkerInterrupt('The worker chat changed before the interrupt.')
          }
        })
  return { stop, requireCurrent }
}

async function prepareChatInterrupt(
  sessionId: string,
  dispatchId: string,
  requireCurrent: () => void
): Promise<InterruptTurn | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw refuseWorkerInterrupt('The worker chat host is unavailable.')
  }
  const fence = host.deps.store.getConversation(sessionId)?.currentFence
  const work = await host.currentWorkAtRest(sessionId)
  requireCurrent()
  if (!work) {
    throw refuseWorkerInterrupt('Orca could not verify the chat worker’s current turn.')
  }
  if (!work.working()) {
    return null
  }

  if (
    fence === undefined ||
    fence === null ||
    host.deps.store.getConversation(sessionId)?.currentFence !== fence
  ) {
    throw refuseWorkerInterrupt('The worker chat has no current provider connection.')
  }
  const turnId = work.activeTurnId() ?? undefined
  return async () => {
    requireCurrent()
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
            fields: { turnId }
          })
        },
        turnId
      }
    )
    if (!result.ok) {
      throw refuseWorkerInterrupt(result.refusal.message)
    }
    // Stop enqueues wind-down before it returns, so verify behind it without reopening the lane.
    const completion = await withTimeoutResult(
      host.serialize(sessionId, () => host.currentWork(sessionId)),
      INTERRUPT_TIMEOUT_MS
    )
    if (
      !completion.ok ||
      (completion.value?.working() &&
        completion.value.activeTurnId() === work.activeTurnId() &&
        host.deps.store.getConversation(sessionId)?.currentFence === fence)
    ) {
      throw refuseWorkerInterrupt('Orca could not confirm the chat worker’s turn ended.')
    }
    return result.value.cancelled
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
  if (!isNativeChatSupportedAgent(turn.agentType)) {
    throw refuseWorkerInterrupt('Orca cannot safely interrupt this terminal agent.')
  }
  return async () => {
    const timeout = AbortSignal.timeout(INTERRUPT_TIMEOUT_MS)
    const writeEscape = async (): Promise<void> => {
      const written = await runtime.sendTerminalAgentInterrupt(handle, {
        inputKind: 'orchestration',
        signal: timeout,
        requireWriteSettlement: true,
        beforeWrite: () => {
          requireCurrent()
          if (!processCurrent(handle)) {
            throw refuseWorkerInterrupt('The terminal process changed before the interrupt.')
          }
          const current = status()
          if (
            !current ||
            current.turnStartedAt !== turn.turnStartedAt ||
            current.stateStartedAt !== turn.stateStartedAt ||
            current.state !== turn.state
          ) {
            throw refuseWorkerInterrupt('The terminal worker’s turn changed before the interrupt.')
          }
        }
      })
      if (!written.accepted || written.bytesWritten === 0) {
        throw refuseWorkerInterrupt('Orca could not confirm the interrupt reached the terminal worker.')
      }
    }
    await writeEscape()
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
    return true
  }
}
