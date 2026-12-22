import { stat } from 'node:fs/promises'
import { isEquivalentPaneKey } from '../../orchestration/db/pane-key-match'
import { awaitWithinDeadline } from '../../../../shared/concurrency/promise-timeout-fallback'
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

import { ACCOUNT_MOVE_CONTINUATION } from '../../../../shared/agent-session/lifecycle/stopping/account-move-continuation'

type Refusal = { moved: false; reason: string }
const refuse = (reason: string): Refusal => ({ moved: false, reason })
type ManualPaneResult = (
  | { stage: 'untouched' | 'stopped' }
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
  if (agent === 'claude') {
    const path = pane.session.transcriptPath
    const file = path && (await stat(path).catch(() => null))
    if (!file || !file.isFile() || !file.size) {
      return refuse('unknown_session')
    }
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
  const current = () => !controller.signal.aborted && Date.now() < deadline && sameAccount()
  const unique = () =>
    holders.target === target &&
    holders.sessionByPty.get(ptyId) === session.id &&
    isEquivalentPaneKey(holders.paneKeyByPty.get(ptyId) ?? '', paneKey) &&
    holders.holders.get(session.id) === 1 &&
    !Array.from(terminal.sessionRowPaneKeys?.(session.id) ?? []).some(
      (key) => !isEquivalentPaneKey(key, paneKey)
    )
  let busy = !isAgentPaneIdlePhase(mover.phaseOf(paneKey))
  const dispatch = mover.paneRestartDispatchId?.(paneKey)
  const worker = mover.capturePaneRestartWorker?.(candidate)
  if (!worker?.eligible() || dispatch !== worker.dispatchId) {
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
    if (!busy && active) {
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
  const reason = beforeStop() ?? (await runtime.manualPaneRestartRefusal(candidate, holders))
  if (reason) {
    return refuse(reason)
  }
  if (!current()) {
    return refuse('superseded')
  }
  if (!(await terminal.paneStillMoves?.(candidate))) {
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
      let stopping = false
      const failure = (reason: string): ManualPaneResult => ({
        stage: stopping ? 'stopped' : 'untouched',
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
      let interrupted = false
      let stopListening: (() => void) | undefined
      let submitted = false
      const manualMove = {
        current,
        beforeStop,
        get busy() {
          return busy && !interrupted
        },
        prepareInput: () => runtime.prepareMoveInputCheck(ptyId),
        get stopBegan() {
          return stopping
        },
        stopping: () => {
          const facts = runtime.terminalRunFacts
          const revision = facts.readTypedInputRevision(ptyId)
          stopListening = facts.onInput((id) => {
            if (id === ptyId && facts.readTypedInputRevision(id) !== revision) {
              interrupted = true
            }
          })
          stopping = true
        },
        signal: controller.signal,
        unconfirmed: () => {
          submitted = true
        }
      }
      const restart = runtime.restartAgentPaneInPlace(
        ptyId,
        {
          agent,
          providerSession: session,
          worker,
          manualMove,
          sameAccount,
          useSelectedAccount: true,
          followupPrompt: ACCOUNT_MOVE_CONTINUATION,
          assertBeforeFollowup() {
            if (!current() || interrupted) {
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
          return foreground.ok && !!foreground.value
        }
      )
      try {
        const waited = await awaitWithinDeadline(restart, deadline, Date.now)
        if (!waited.ok && !stopping) {
          return failure('timeout')
        }
        const result = waited.ok ? waited.value : await restart
        if (!result.ok) {
          return failure(
            !current() ? (Date.now() >= deadline ? 'timeout' : 'superseded') : result.reason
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
        if ((await worker.workerBound) === false) {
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
              runtime.reportMoveContinuation(worker.dispatchId, submitted)
            } catch {
              return { ...moved, prompt, reason: 'worker_not_bound' }
            }
          }
        }
        const reason = interrupted
          ? 'input_during_stop'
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
        stopListening?.()
        controller.abort()
      }
    }
  }
}
