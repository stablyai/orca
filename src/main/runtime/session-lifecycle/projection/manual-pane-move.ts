import { stat } from 'node:fs/promises'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import {
  awaitWithinDeadline,
  withTimeoutResult
} from '#shared/concurrency/promise-timeout-fallback'
import { agentProviderSessionsEqual } from '../../../../shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  AutomaticSwitchTerminalAdapter,
  AutomaticSwitchTerminalPane
} from '../../../providers/accounts/automatic-switch-adapter'
import { isLocalLivePty } from '../../terminal/identity/terminal-pane-account-match'
import { ptyInList } from '../../terminal/records/runtime-terminal-state-records'
import type { AutomaticPaneHolderSnapshot } from './automatic-pane-holders'
import {
  isAgentPaneIdlePhase,
  TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS,
  type AutomaticPaneMover
} from './automatic-pane-move'
import type { OrcaRuntimeService } from '../../orca-runtime'
import type { RuntimeTerminalCreate } from '#shared/terminal/runtime/runtime-terminal-create-contract'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { readTerminalStartFailure } from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import { LaunchedAgentExitedError } from '../../terminal/wait/launched-agent-exit-watch'

import { ACCOUNT_MOVE_CONTINUATION } from '../../../../shared/agent-session/lifecycle/stopping/account-move-continuation'

/** How the resumed idle agent started: it can quit, as when it cannot resume, or wait on a prompt. */
async function idleStart(
  runtime: OrcaRuntimeService,
  agent: TuiAgent,
  created: RuntimeTerminalCreate | undefined,
  deadline: number
): Promise<'ready' | 'exited' | 'unknown'> {
  if (!created) {
    return 'unknown'
  }
  const { waitForWorkerAgentReady } =
    await import('../../terminal/wait/launched-agent-composer-readiness')
  return waitForWorkerAgentReady(runtime, created.handle, {
    agent,
    reusesTerminal: false,
    timeoutMs: Math.max(1, deadline - Date.now()),
    creation: created
  }).then(
    (wait) => (wait.satisfied ? 'ready' : wait.status === 'exited' ? 'exited' : 'unknown'),
    (error: unknown) =>
      error instanceof LaunchedAgentExitedError || readTerminalStartFailure(error)
        ? 'exited'
        : 'unknown'
  )
}

type Refusal = { moved: false; reason: string }
const refuse = (reason: string): Refusal => ({ moved: false, reason })
type ManualPaneResult = (
  | { stage: 'untouched' | 'stopped' }
  | { stage: 'stop_failed'; stillRunning: boolean }
  | { stage: 'moved'; ptyId: string; keptOldAccount: boolean }
) & { prompt: 'none' | 'refused' | 'unconfirmed' | 'started'; reason: string | null }
export type ManualPaneMove = {
  busy: boolean
  source: string | null
  dispatchId: string | null
  incarnationId: string
  move: () => Promise<ManualPaneResult>
}

type Probe = {
  runtime: OrcaRuntimeService
  mover: AutomaticPaneMover
  terminal: AutomaticSwitchTerminalAdapter
  pane: AutomaticSwitchTerminalPane
  holders: AutomaticPaneHolderSnapshot
  target: string | null
  deadline: number
  /** Whether the turn now running is one the person agreed to interrupt. */
  mayInterrupt?: () => boolean
  isCurrent: () => boolean
}

/** Use one holder scan per pass. The caller invalidates it on PTY changes and owns selection consent. */
export async function inspectManualPaneMove(input: Probe): Promise<Refusal | ManualPaneMove> {
  const result = await awaitWithinDeadline(
    probe(input).catch(() => refuse('unverified')),
    input.deadline,
    Date.now
  )
  return result.ok ? result.value : refuse('timeout')
}

async function probe(input: Probe): Promise<Refusal | ManualPaneMove> {
  const { runtime, mover, terminal, pane, holders, target, deadline, isCurrent } = input
  const { agent, pty, paneKey } = pane
  const { ptyId, incarnationId, worktreeId } = pty
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'antigravity') {
    return refuse('unsupported')
  }
  if (!terminal.agents.includes(agent) || !terminal.resumes) {
    return refuse(agent === 'codex' ? 'isolated_history' : 'cannot_follow')
  }
  if (pty.isWsl || pty.wslDistro) {
    return refuse('wsl')
  }
  if (!isLocalLivePty(pty) || !ptyInList(pty, 'host') || isRemoteRuntimePtyId(ptyId)) {
    return refuse('not_local')
  }
  if (!incarnationId || !parsePaneKey(paneKey)) {
    return refuse('unstable_pane')
  }
  if (!pane.session?.id.trim()) {
    return refuse('unknown_session')
  }
  // SessionStart can name an empty Claude pane before the first turn creates its transcript.
  if (agent === 'claude' && !(await hasClaudeTranscript(pane.session.transcriptPath))) {
    return refuse('unknown_session')
  }
  if (pane.cannotFollow) {
    return refuse('cannot_follow')
  }
  const session = { ...pane.session }
  const candidate = { ...pane, session }
  const source = terminal.paneAccount(candidate)
  if (source === undefined) {
    return refuse('unknown_account')
  }
  if (source === target) {
    return refuse('already_selected')
  }
  const revision = terminal.accountRevision?.()
  const sameAccount = () =>
    isCurrent() &&
    terminal.resumes &&
    terminal.accountRevision?.() === revision &&
    terminal.hostAccount() === target
  const controller = new AbortController()
  const expired = () => controller.signal.aborted || Date.now() >= deadline
  const current = () => !expired() && sameAccount()
  const unique = () =>
    holders.target === target &&
    holders.sessionByPty.get(ptyId) === session.id &&
    isEquivalentPaneKey(holders.paneKeyByPty.get(ptyId) ?? '', paneKey) &&
    holders.holders.get(session.id) === 1 &&
    !Array.from(terminal.sessionRowPaneKeys?.(session.id) ?? []).some(
      (key) => !isEquivalentPaneKey(key, paneKey)
    )
  let busy = !isAgentPaneIdlePhase(mover.phaseOf(paneKey))
  let dispatch = mover.paneRestartDispatchId?.(paneKey)
  if (dispatch === undefined && runtime.parts.orchestration.getExistingOrchestrationDb()) {
    dispatch = mover.paneRestartDispatchId?.(paneKey)
  }
  const worker = mover.capturePaneRestartWorker?.(candidate)
  if (!worker?.eligible() || (dispatch !== undefined && dispatch !== worker.dispatchId)) {
    return refuse('worker_unavailable')
  }
  const beforeStop = () => {
    if (!current()) {
      return Date.now() >= deadline ? 'timeout' : 'superseded'
    }
    if (!unique()) {
      return 'shared_session'
    }
    const active = !isAgentPaneIdlePhase(mover.phaseOf(paneKey))
    if (active && (!busy || input.mayInterrupt?.() === false)) {
      return 'turn_started'
    }
    busy = active
    const live = terminal.paneForKey?.(paneKey)
    return !!live &&
      live.agent === agent &&
      live.paneKey === paneKey &&
      !live.cannotFollow &&
      live.pty.ptyId === ptyId &&
      live.pty.worktreeId === worktreeId &&
      live.pty.incarnationId === incarnationId &&
      isLocalLivePty(live.pty) &&
      agentProviderSessionsEqual(agent, session, live.session ?? undefined) &&
      session.transcriptPath === live.session?.transcriptPath &&
      terminal.paneAccount(live) === source
      ? null
      : 'stale_pane'
  }
  const reason =
    beforeStop() ?? (await runtime.parts.restarts.manualPaneRestartRefusal(candidate, holders))
  if (reason) {
    return refuse(reason)
  }
  if (!current()) {
    return refuse('superseded')
  }
  if ((await terminal.paneStillMoves?.(candidate)) !== true) {
    return refuse('foreground_unverified')
  }
  const changed = beforeStop()
  if (changed || !worker.eligible()) {
    return refuse(changed ?? 'worker_unavailable')
  }
  let consumed = false
  return {
    busy,
    source,
    incarnationId,
    dispatchId: worker.dispatchId,
    async move(): Promise<ManualPaneResult> {
      const failure = (reason: string, stopped = false): ManualPaneResult => ({
        stage: stopped ? 'stopped' : 'untouched',
        prompt: 'none',
        reason
      })
      if (consumed) {
        return failure('already_consumed')
      }
      consumed = true
      try {
        const stale = beforeStop()
        if (stale || !worker.eligible()) {
          return failure(stale ?? 'worker_unavailable')
        }
      } catch {
        return failure('preflight_failed')
      }
      let submitted = false
      const manualMove = {
        beforeStop,
        get busy() {
          return busy
        },
        stopBegan: false,
        signal: controller.signal,
        unconfirmed: () => {
          submitted = true
        }
      }
      const restart = runtime.parts.restarts.restartAgentPaneInPlace(
        ptyId,
        {
          agent,
          providerSession: session,
          worker,
          manualMove,
          useSelectedAccount: true,
          followupPrompt: ACCOUNT_MOVE_CONTINUATION,
          ...(terminal.continueBeforePaste && {
            followupBeforePaste: (id) => terminal.continueBeforePaste!(candidate, id)
          }),
          assertBeforeFollowup() {
            // The interrupted turn goes on under a newer pick too.
            if (expired()) {
              throw new Error('startup_followup_expired')
            }
          }
        },
        async () => {
          if (!current()) {
            return false
          }
          const check = Promise.resolve(terminal.paneStillMoves?.(candidate))
          const foreground = await awaitWithinDeadline(check, deadline, Date.now)
          return foreground.ok && foreground.value === true
        }
      )
      try {
        const waited = await awaitWithinDeadline(restart, deadline, Date.now)
        if (!waited.ok) {
          // The restart itself cleans up; nothing here waits for it or tries again.
          return manualMove.stopBegan
            ? { stage: 'stopped', prompt: 'unconfirmed', reason: 'timeout' }
            : failure('timeout')
        }
        const result = waited.value
        if (!result.ok) {
          if (result.reason === 'stop_failed') {
            return {
              stage: 'stop_failed',
              stillRunning: runtime.parts.restoredPanes.ptyStillLive(ptyId, incarnationId),
              prompt: 'none',
              reason: result.reason
            }
          }
          return failure(
            !current() ? (Date.now() >= deadline ? 'timeout' : 'superseded') : result.reason,
            manualMove.stopBegan
          )
        }
        const moved = {
          stage: 'moved',
          ptyId: result.ptyId,
          keptOldAccount: !!result.keptOldAccount
        } as const
        if (!result.keptOldAccount) {
          const account = sameAccount() ? target : undefined
          mover.noteRestarted(agent, terminal, candidate, result.ptyId, account)
        }
        // Even past the deadline, a bind that has just happened is still heard.
        const bound = await withTimeoutResult(
          worker.workerBound ?? Promise.resolve(true),
          Math.max(1000, deadline - Date.now())
        )
        if (!bound.ok) {
          return { ...moved, prompt: 'unconfirmed', reason: 'timeout' }
        }
        if (!bound.value) {
          return { ...moved, prompt: busy ? 'refused' : 'none', reason: 'worker_not_bound' }
        }
        let prompt: ManualPaneResult['prompt'] = 'none'
        if (busy) {
          const expires = Math.min(
            deadline,
            Date.now() + (worker.dispatched ? 60_000 : TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
          )
          const accepted = await awaitWithinDeadline(
            result.followupAccepted ?? Promise.resolve(false),
            expires,
            Date.now
          )
          prompt = accepted.ok && accepted.value ? 'started' : submitted ? 'unconfirmed' : 'refused'
          if (prompt !== 'started' && worker.dispatchId) {
            try {
              worker.assertPrompt()
              runtime.parts.usageLimits.reportMoveContinuation(worker.dispatchId, submitted)
            } catch {
              return { ...moved, prompt, reason: 'worker_not_bound' }
            }
          }
        }
        // An interrupted agent proves itself by taking its message; an idle one must be watched.
        const start = busy ? 'ready' : await idleStart(runtime, agent, result.created, deadline)
        const reason =
          start === 'exited'
            ? 'agent_exited'
            : start === 'unknown'
              ? 'agent_not_ready'
              : !sameAccount()
                ? 'superseded'
                : busy && Date.now() >= deadline
                  ? 'timeout'
                  : result.keptOldAccount
                    ? 'kept_old_account'
                    : prompt === 'refused' || prompt === 'unconfirmed'
                      ? `followup_${prompt}`
                      : null
        return { ...moved, prompt, reason }
      } finally {
        controller.abort()
      }
    }
  }
}

export async function hasClaudeTranscript(path: string | undefined) {
  const file = path && (await stat(path).catch(() => null))
  return !!file && file.isFile() && file.size > 0
}
