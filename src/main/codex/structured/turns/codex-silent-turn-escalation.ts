import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import {
  restateKeptCodexBackgroundWork,
  type KeptCodexTurn
} from '../threads/codex-kept-turn-ordinals'
import type { KeptCodexSnapshot } from '../threads/codex-kept-snapshot'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import {
  CODEX_SILENT_TURN_TOOL_ITEM_TYPES,
  type CodexSilentTurnNotificationEffect
} from './codex-silent-turn-activity'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import { createCodexSilentTurnWatch } from './codex-silent-turn-watch'
import type { interruptCodexTurn } from './codex-structured-turn-cancellation'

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
  | 'keptStateUnproven'
  | 'forceCloseUnexpected'
> & {
  prompts: Pick<CodexSession['prompts'], 'sizes'>
  backgroundTasks?: Pick<CodexSession['backgroundTasks'], 'hasWorkingChildren' | 'hasLiveCommands'>
}

export type CodexSilentTurnWatch = {
  seedRunningTurn: (turnId: string, runningToolItemIds?: readonly string[]) => void
  observeNotification: (threadId: string, method: string, params: unknown) => void
  observeAnswer: () => void
  syncHolds: () => void
  noteExplicitStop: (turnId?: string) => void
  wasStalledTurn: (turnId: string) => boolean
  holdsSteers: () => boolean
  blocksSteer: (turnId: string) => boolean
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

const MAX_RECENT_STALLED_TURNS = 64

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

export function createCodexSteerGateWaiters(holdsSteers: () => boolean) {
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
    clear: wakeAll,
    size: () => waiters.size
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

export function applyCodexSilentTurnEffect(
  activeTools: Set<string>,
  effect: CodexSilentTurnNotificationEffect
): boolean {
  if (effect.kind === 'tool-started') {
    activeTools.add(effect.key)
    return true
  }
  if (effect.kind === 'tool-completed') {
    return activeTools.delete(effect.key) || effect.genuine
  }
  return effect.kind === 'genuine-activity'
}

export function protectedCodexOwnWorkReason(
  session: CodexSilentTurnSession,
  stalledTurnId: string,
  hasActiveWatchedTools: boolean
): string | null {
  if (session.keptStateUnproven) {
    return 'kept-state-unproven'
  }
  if (session.prompts.sizes.prompts > 0) {
    return 'open-prompt'
  }
  if (hasActiveWatchedTools) {
    return 'active-tool'
  }
  if (session.backgroundTasks?.hasWorkingChildren()) {
    return 'child-worker'
  }
  if (session.backgroundTasks?.hasLiveCommands()) {
    return 'background-command'
  }
  return [...(session.activeTurnIds ?? [])].some((id) => id !== stalledTurnId)
    ? 'other-active-turn'
    : null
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
  syncCodexSilentTurnRecoveryState(session)
}

export function syncCodexSilentTurnRecoveryState(session: CodexSession): void {
  session.silentTurnWatch?.syncHolds()
  session.connection.sharedRecovery?.noteStateChanged()
}

export function observeCodexBackgroundWorkAndSync(
  session: CodexSession,
  event: Parameters<CodexSession['backgroundTasks']['observe']>[0],
  hadProtectedWork: boolean
): void {
  const changed = session.backgroundTasks.observe(event, session.prompts.takeAbandonedCommands())
  if (changed || session.backgroundTasks.hasProtectedWork() !== hadProtectedWork) {
    syncCodexSilentTurnRecoveryState(session)
  }
}

export function escalateOwnCodexSilentTurn(input: {
  sessionId: string
  session: CodexSilentTurnSession
  turnId: string
  hasActiveWatchedTools: boolean
  logger?: CodexStructuredSessionAdapterDeps['logger']
  onDone: () => void
}): boolean {
  const reason = protectedCodexOwnWorkReason(
    input.session,
    input.turnId,
    input.hasActiveWatchedTools
  )
  if (reason !== null) {
    input.logger?.warn('preserving owned Codex server during unconfirmed silent turn', {
      scope: 'codex-silent-turn',
      sessionId: input.sessionId,
      turnId: input.turnId,
      reason
    })
    return false
  }
  if (!input.session.forceCloseUnexpected) {
    return false
  }
  void input.session
    .forceCloseUnexpected(new Error('codex turn stopped responding after interrupt timed out'))
    .catch(() => {})
    .finally(input.onDone)
  return true
}

export async function runCodexSilentTurnInterrupt(input: {
  session: CodexSilentTurnSession
  turnId: string
  interrupt: typeof interruptCodexTurn
  interruptTimeoutMs: number
  confirmMs: number
  stillCurrent: () => boolean
  hasActiveTools: () => boolean
  onUnconfirmed: () => void
  onConfirmed: () => void
  escalateOwnServer: () => void
}): Promise<void> {
  const result = await input
    .interrupt({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: interruptCodexTurn reads only connection, threadId, abortedTurnIds, and dispatchEchoes.
      session: input.session as CodexSession,
      threadId: input.session.threadId,
      turnId: input.turnId,
      requestTimeoutMs: input.interruptTimeoutMs
    })
    .catch(() => undefined)
  if (!input.stillCurrent()) {
    return
  }
  // A confirmed named-turn interrupt reply proves the turn completed or aborted; never escalate.
  if (result?.cancelled === true) {
    input.onConfirmed()
    return
  }
  await input.session.turnOpenWaits.wait(input.turnId, input.confirmMs)
  if (!input.stillCurrent()) {
    return
  }
  input.onUnconfirmed()
  if (input.session.connection.sharedRecovery) {
    input.session.connection.sharedRecovery.quarantine(
      () =>
        protectedCodexOwnWorkReason(input.session, input.turnId, input.hasActiveTools()) === null
    )
  } else {
    input.escalateOwnServer()
  }
}

export function attachCodexSilentTurnWatch(input: {
  sessionId: string
  session: CodexSession
  sessions: ReadonlyMap<string, CodexSession>
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    'silentTurnBudgetMs' | 'silentTurnInterruptTimeoutMs' | 'silentTurnConfirmMs' | 'logger'
  >
  keptTurns: readonly KeptCodexTurn[]
}): void {
  const { sessionId, session, sessions, deps, keptTurns } = input
  session.connection.sharedRecovery?.setProtectedWorkload(
    () => session.keptStateUnproven === true || session.backgroundTasks.hasProtectedWork()
  )
  const watch = createCodexSilentTurnWatch({
    sessionId,
    session: () => sessions.get(sessionId),
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    ...(deps.logger ? { logger: deps.logger } : {}),
    ...(deps.silentTurnBudgetMs !== undefined ? { budgetMs: deps.silentTurnBudgetMs } : {}),
    ...(deps.silentTurnInterruptTimeoutMs !== undefined
      ? { interruptTimeoutMs: deps.silentTurnInterruptTimeoutMs }
      : {}),
    ...(deps.silentTurnConfirmMs !== undefined ? { confirmMs: deps.silentTurnConfirmMs } : {})
  })
  for (const turn of keptTurns) {
    if (turn.threadId === session.threadId && turn.status === 'inProgress') {
      // Reattach replays no starts, so every tool the snapshot shows running holds the turn.
      watch.seedRunningTurn(
        turn.turnId,
        turn.items
          .filter(
            (item) =>
              item.status === 'inProgress' && CODEX_SILENT_TURN_TOOL_ITEM_TYPES.has(item.type)
          )
          .map((item) => item.id)
      )
    }
  }
  session.silentTurnWatch = watch
}
