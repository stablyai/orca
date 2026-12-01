import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionCancelOutcome } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { readRecord } from '../../app-server/codex-item-field-readers'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { checkDispatchAuthority } from './codex-structured-dispatch-authority'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import type { interruptCodexTurn } from './codex-structured-turn-cancellation'
import { restateKeptCodexBackgroundWork } from '../threads/codex-kept-turn-ordinals'
import type { KeptCodexSnapshot } from '../threads/codex-kept-snapshot'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'

const MAX_RECENT_STALLED_TURNS = 64

export type WatchedCodexTurnState = {
  readonly turnId: string
  readonly activeTools: Set<string>
  /** Dirty bit set on genuine turn progress; checked on timer tick without per-frame resets. */
  activeSinceCheck: boolean
  timer: ReturnType<typeof setTimeout> | null
  recoveryAbort: AbortController | null
  pendingInterrupt: Promise<AgentSessionCancelOutcome | undefined> | null
  held: boolean
  expired: boolean
  recovering: boolean
  unconfirmed: boolean
  explicitlyStopped: boolean
  stops: number
}

export function createWatchedCodexTurnState(turnId: string): WatchedCodexTurnState {
  return {
    turnId,
    activeTools: new Set(),
    activeSinceCheck: false,
    timer: null,
    recoveryAbort: null,
    pendingInterrupt: null,
    held: false,
    expired: false,
    recovering: false,
    unconfirmed: false,
    explicitlyStopped: false,
    stops: 0
  }
}

export type CodexSilentTurnSession = Pick<
  CodexSession,
  | 'threadId'
  | 'fence'
  | 'acquisitionGeneration'
  | 'ended'
  | 'activeTurnIds'
  | 'abortedTurnIds'
  | 'dispatchEchoes'
  | 'turnOpenWaits'
  | 'connection'
  | 'forceCloseUnexpected'
> & {
  prompts: Pick<CodexSession['prompts'], 'sizes'> & {
    resolveRequest?: (requestId: number | string) => boolean
  }
  backgroundTasks?: Pick<CodexSession['backgroundTasks'], 'hasWorkingChildren' | 'hasLiveCommands'>
}

export type CodexSilentTurnWatch = {
  seedRunningTurn: (turnId: string, runningToolItemIds?: readonly string[]) => void
  observeNotification: (threadId: string, method: string, params: unknown) => void
  observeAnswer: () => void
  syncHolds: () => void
  noteExplicitStop: (turnId?: string) => Promise<AgentSessionCancelOutcome | undefined> | null
  resumeAfterFailedStop: (turnId: string) => void
  wasStalledTurn: (turnId: string) => boolean
  holdsSteers: () => boolean
  blocksSteer: (turnId: string) => boolean
  trackedTurnCounts: () => { running: number; stopped: number }
  waitUntilSteerGateClears: (signal?: AbortSignal) => Promise<void>
  dispose: () => void
}

export type CodexSilentTurnWatchDeps = {
  sessionId: string
  session: () => CodexSilentTurnSession | undefined
  isCurrent: () => boolean
  logger?: StructuredAgentSessionLogger
  budgetMs?: number
  interruptTimeoutMs?: number
  confirmMs?: number
  interruptTurn?: typeof interruptCodexTurn
}

export function rememberStalledCodexTurn(stalledTurnIds: Set<string>, turnId: string): void {
  stalledTurnIds.delete(turnId)
  stalledTurnIds.add(turnId)
  while (stalledTurnIds.size > MAX_RECENT_STALLED_TURNS) {
    const oldest = stalledTurnIds.values().next().value
    if (oldest === undefined) {
      break
    }
    stalledTurnIds.delete(oldest)
  }
}

export function isCodexTurnSilenceHeld(
  activeToolCount: number,
  session: CodexSilentTurnSession
): boolean {
  return (
    activeToolCount > 0 ||
    session.prompts.sizes.prompts > 0 ||
    session.backgroundTasks?.hasWorkingChildren() === true ||
    session.backgroundTasks?.hasLiveCommands() === true
  )
}

export function hasOtherActiveCodexTurn(session: CodexSilentTurnSession, turnId: string): boolean {
  // An acknowledged Stop may never send turn/completed, so it no longer counts as live work.
  for (const id of session.activeTurnIds ?? []) {
    if (id !== turnId && !session.abortedTurnIds?.has(id)) {
      return true
    }
  }
  return false
}

export function createCodexSteerGate(holdsSteers: () => boolean) {
  const waiters = new Set<() => void>()
  const wakeAll = (): void => {
    for (const wake of Array.from(waiters)) {
      waiters.delete(wake)
      wake()
    }
  }
  return {
    wait: (signal?: AbortSignal): Promise<void> => {
      if (!holdsSteers()) {
        return Promise.resolve()
      }
      if (signal?.aborted) {
        return Promise.reject(abortSignalReason(signal))
      }
      return new Promise<void>((resolve, reject) => {
        const onWake = (): void => {
          waiters.delete(onWake)
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = (): void => {
          waiters.delete(onWake)
          signal?.removeEventListener('abort', onAbort)
          reject(abortSignalReason(signal!))
        }
        waiters.add(onWake)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    },
    flush: (): void => {
      if (!holdsSteers()) {
        wakeAll()
      }
    },
    clear: wakeAll
  }
}

export async function waitForCodexSteerGate(
  host: CodexTurnHost,
  input: { clientMessageId: string; signal?: AbortSignal; isCurrent?: () => boolean }
): Promise<void> {
  while (host.silentTurnWatch?.holdsSteers()) {
    await host.silentTurnWatch.waitUntilSteerGateClears(input.signal).catch((error) => {
      host.dispatchEchoes.disarm(input.clientMessageId)
      checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
      throw error
    })
    checkDispatchAuthority(host, input.clientMessageId, input.signal, input.isCurrent)
  }
}

export function escalateUnconfirmedCodexTurn(input: {
  session: CodexSilentTurnSession
  turnId: string
  hasActiveTools: boolean
  allowClosed?: true
  onDone: () => void
}): boolean {
  const { session, turnId, hasActiveTools, allowClosed, onDone } = input
  if (
    session.ended ||
    (!allowClosed && session.connection.closed) ||
    !session.forceCloseUnexpected ||
    isCodexTurnSilenceHeld(hasActiveTools ? 1 : 0, session) ||
    hasOtherActiveCodexTurn(session, turnId)
  ) {
    return false
  }
  void session
    .forceCloseUnexpected(new Error('codex turn stopped responding after interrupt timed out'))
    .catch(() => {})
    .finally(onDone)
  return true
}

export function resolveCodexServerRequestPrompt(
  prompts: CodexSilentTurnSession['prompts'],
  params: unknown
): boolean {
  const requestId = readRecord(params).requestId
  if (typeof requestId !== 'number' && typeof requestId !== 'string') {
    return false
  }
  return prompts.resolveRequest?.(requestId) ?? false
}

export async function runCodexSilentTurnRecovery(input: {
  sessionId: string
  session: CodexSilentTurnSession
  state: WatchedCodexTurnState
  interrupt: typeof interruptCodexTurn
  interruptTimeoutMs: number
  confirmMs: number
  logger?: StructuredAgentSessionLogger
  isStillCurrent: () => boolean
  onFinish: (unconfirmed: boolean) => void
}): Promise<void> {
  const { state, session } = input
  state.recoveryAbort?.abort()
  const recoveryAbort = new AbortController()
  state.recoveryAbort = recoveryAbort
  const { fence, acquisitionGeneration } = session
  const stops = state.stops
  const stillCurrent = (): boolean =>
    !state.explicitlyStopped &&
    state.stops === stops &&
    input.isStillCurrent() &&
    !session.ended &&
    session.fence === fence &&
    session.acquisitionGeneration === acquisitionGeneration &&
    session.activeTurnIds?.has(state.turnId) === true
  const finish = (unconfirmed: boolean): void => {
    if (state.recoveryAbort === recoveryAbort) {
      state.recoveryAbort = null
    }
    state.pendingInterrupt = null
    state.recovering = false
    input.onFinish(unconfirmed)
  }
  const pending = input
    .interrupt({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interruptCodexTurn reads only connection, threadId, abortedTurnIds, and dispatchEchoes.
      session: session as CodexSession,
      threadId: session.threadId,
      turnId: state.turnId,
      requestTimeoutMs: input.interruptTimeoutMs,
      fromSilentTurnWatch: true
    })
    .catch((error: unknown) => {
      input.logger?.warn('silent Codex turn interrupt failed', {
        scope: 'codex-silent-turn',
        sessionId: input.sessionId,
        turnId: state.turnId,
        error
      })
      return undefined
    })
  state.pendingInterrupt = pending
  // An acknowledged interrupt stays shareable through confirmation so a user Stop never resends it.
  const outcome = await pending
  if (!outcome?.cancelled && state.pendingInterrupt === pending) {
    state.pendingInterrupt = null
  }
  const confirmDeadline = Date.now() + input.confirmMs
  while (stillCurrent()) {
    const remaining = confirmDeadline - Date.now()
    if (remaining <= 0) {
      break
    }
    await session.turnOpenWaits.wait(state.turnId, remaining, recoveryAbort.signal)
  }
  finish(stillCurrent())
}

export function observeCodexBackgroundWorkAndSync(
  session: CodexSession,
  event: Parameters<CodexSession['backgroundTasks']['observe']>[0],
  hadProtectedWork: boolean
): void {
  const promptResolved =
    event.method === 'serverRequest/resolved' &&
    resolveCodexServerRequestPrompt(session.prompts, event.params)
  const changed = session.backgroundTasks.observe(event, session.prompts.takeAbandonedCommands())
  if (
    promptResolved ||
    changed ||
    session.backgroundTasks.hasProtectedWork() !== hadProtectedWork
  ) {
    session.silentTurnWatch?.syncHolds()
  }
  session.backgroundTasks.publishChildWork()
}

export function finishKeptCodexReattach(
  session: CodexSession,
  kept: KeptCodexSnapshot,
  subagentExecutions: CodexSubagentExecutions
): void {
  restateKeptCodexBackgroundWork(
    session.backgroundTasks,
    kept.turns,
    session.connection.relay?.endedWork()?.command,
    session.connection.relay?.openWork()?.command ?? kept.open,
    kept.spawns,
    subagentExecutions
  )
  session.silentTurnWatch?.syncHolds()
}
