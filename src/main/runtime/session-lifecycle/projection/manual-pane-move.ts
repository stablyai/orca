import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import type { PaneRestartSession } from './restart-agent-pane-types'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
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
import { TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS, type AutomaticPaneMover } from './automatic-pane-move'
import type { OrcaRuntimeWithRestartAgentPaneInPlace } from './restart-agent-pane-in-place'

type Refusal = { moved: false; reason: string }
const refuse = (reason: string): Refusal => ({ moved: false, reason })
type ManualPaneResult = Refusal | { moved: true; ptyId: string; continued: boolean }
export type ManualPaneMove = {
  busy: boolean
  source: string | null
  dispatchId: string | null
  incarnationId: string
  move: () => Promise<ManualPaneResult>
}

type Probe = {
  runtime: Pick<OrcaRuntimeWithRestartAgentPaneInPlace, 'manualPaneRestartRefusal'>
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

async function probe({
  runtime,
  mover,
  terminal,
  pane,
  holders,
  target,
  deadline,
  isCurrent
}: Probe): Promise<Refusal | ManualPaneMove> {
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
  let expires = deadline
  const current = () =>
    Date.now() < expires &&
    isCurrent() &&
    terminal.resumes &&
    terminal.accountRevision?.() === revision &&
    terminal.hostAccount() === target
  const unique = () =>
    holders.target === target &&
    holders.sessionByPty.get(ptyId) === session.id &&
    holders.paneKeyByPty.get(ptyId) === paneKey &&
    holders.holders.get(session.id) === 1 &&
    !Array.from(terminal.sessionRowPaneKeys?.(session.id) ?? []).some((key) => key !== paneKey)
  if (!unique()) {
    return refuse('shared_session')
  }
  const phase = mover.phaseOf(paneKey)
  if (phase === 'needs-you') {
    return refuse('awaiting_input')
  }
  const busy = phase === 'working'
  const dispatch = mover.paneRestartDispatchId?.(paneKey)
  const worker = mover.capturePaneRestartWorker?.(candidate)
  if (!worker?.eligible() || dispatch !== worker.dispatchId) {
    return refuse('worker_unavailable')
  }
  const beforeStop = () => {
    const live = terminal.paneForKey?.(paneKey)
    return (
      !!live &&
      live.agent === agent &&
      live.paneKey === paneKey &&
      !live.cannotFollow &&
      live.pty.ptyId === ptyId &&
      live.pty.worktreeId === worktreeId &&
      live.pty.incarnationId === incarnationId &&
      isLocalLivePty(live.pty) &&
      agentProviderSessionsEqual(agent, session, live.session ?? undefined) &&
      session.transcriptPath === live.session?.transcriptPath &&
      terminal.paneAccount(live) === source &&
      phase === mover.phaseOf(paneKey) &&
      unique() &&
      current()
    )
  }
  if (!beforeStop()) {
    return refuse('stale_pane')
  }
  const reason = await runtime.manualPaneRestartRefusal(candidate)
  if (reason) {
    return refuse(reason)
  }
  if (!current()) {
    return refuse('superseded')
  }
  if (!(await terminal.paneStillMoves?.(candidate))) {
    return refuse('foreground_unverified')
  }
  if (!beforeStop() || !worker.eligible()) {
    return refuse('superseded')
  }
  let consumed = false
  return {
    busy,
    source,
    incarnationId,
    dispatchId: worker.dispatchId,
    async move() {
      if (consumed) {
        return refuse('already_consumed')
      }
      consumed = true
      if (!beforeStop() || !worker.eligible()) {
        return refuse('superseded')
      }
      let unconfirmed = false
      const result = await mover.movePane(agent, terminal, candidate, {
        target,
        worker,
        deadline,
        isCurrent: current,
        manual: {
          busy,
          beforeStop,
          current,
          unconfirmed: () => {
            unconfirmed = true
          }
        }
      })
      if (!result.moved) {
        return result
      }
      if (!result.ptyId || !current()) {
        return refuse('superseded')
      }
      if (worker.workerBound) {
        const bound = await awaitWithinDeadline(worker.workerBound, deadline, Date.now)
        if (!bound.ok || !bound.value) {
          return refuse('worker_not_bound')
        }
      }
      if (busy) {
        expires = Math.min(
          deadline,
          Date.now() + (worker.dispatched ? 60_000 : TERMINAL_LIMIT_FOLLOWUP_TIMEOUT_MS)
        )
        if (!result.followupAccepted) {
          return refuse('followup_unconfirmed')
        }
        const accepted = await awaitWithinDeadline(result.followupAccepted, expires, Date.now)
        if (!accepted.ok || unconfirmed) {
          return refuse('followup_unconfirmed')
        }
        if (!accepted.value) {
          return refuse('followup_refused')
        }
      }
      return current()
        ? { moved: true, ptyId: result.ptyId, continued: busy }
        : refuse('superseded')
    }
  }
}

export function manualSuccessor(
  session: PaneRestartSession,
  paneKey: string,
  lookup: (id: string) => RuntimePtyWorktreeRecord | undefined
) {
  let successor: RuntimeTerminalCreate | undefined
  const matches = (id: string) => {
    const pty = lookup(id)
    return (
      !!successor &&
      successor.ptyId === id &&
      successor.paneKey === paneKey &&
      !successor.isReattach &&
      successor.agentSessionDisposition !== 'adopted' &&
      pty?.worktreeId === successor.worktreeId &&
      !successor.agentResumeRefused &&
      !successor.agentResumeUnavailable &&
      successor.launchAgent === session.agent &&
      !!successor.incarnationId &&
      pty?.incarnationId === successor.incarnationId &&
      isLocalLivePty(pty) &&
      !!session.providerSession &&
      agentProviderSessionsEqual(
        session.agent,
        session.providerSession,
        successor.resumeProviderSession
      )
    )
  }
  return {
    ready: Promise.withResolvers<boolean>(),
    note(result: RuntimeTerminalCreate) {
      successor = result
    },
    matches,
    assertCurrent() {
      if (!successor?.ptyId || !matches(successor.ptyId)) {
        throw new Error('pane_restart_wrong_successor')
      }
    }
  }
}
