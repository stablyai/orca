import { OrcaRuntimeWithWindowOwnership } from '../../window-ownership/orca-runtime-window-ownership'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { isLiveObservation } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { isChatAgentSuspension } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import type { RuntimeTerminalAgentStatus } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  readExactAgentForeground,
  type LaunchedAgentForeground
} from '../../terminal/wait/launched-agent-foreground'
import {
  isSameAgentProcess,
  type AgentProcessIdentity
} from '../../../../shared/agent-status/process/agent-process-presence'
import { probeAgentProcessPresence } from '../../../../shared/agent-status/process/agent-process-presence-probe'
import { readHostAgentProcess } from '../../../agent-hooks/server/windows-hook-agent-process'
import {
  agentProcessStartedBefore,
  stopMomentNow,
  type StopMoment
} from './agent-process-start-order'
type Runtime = OrcaRuntimeWithWindowOwnership
export type StatusArgs = Parameters<Runtime['getTerminalAgentStatus']>

/** `fg`'s start mark comes before the job takes the terminal, so a read that misses it looks once more. */
const FG_REREAD_MS = 1_000

/** `process`: the stopped agent's own process (pid and start time) its hooks reported, which alone tells stopped,
 *  running again and gone apart. Without one (SSH, WSL, a hookless agent) marks and names decide:
 *  `commandSince` says a command started after the stop, so an exit proven now is no longer the stop's own mark.
 *  `stoppedAt`: when its finish mark reached noteCommandFinished, before any foreground read held it. That can trail
 *  the real stop by the stream's delay: a same-type agent started in between merges with a stop that has no process. */
type StoppedAgent = {
  agent: TuiAgent
  process: AgentProcessIdentity | null
  /** The conversation the pane's live row named when it stopped, if any. */
  sessionId: string | null
  commandSince: boolean
  /** Whether it was its agent's only stopped job when the last command started: only then can that agent's name
   *  in front be this job back, even once a sibling's hold ends. */
  soleAtCommand: boolean
  stoppedAt: StopMoment
}
type PaneAgent = Omit<StoppedAgent, 'stoppedAt'>

/** Which local agent terminals hold a stopped (Ctrl+Z) agent, in chat view or terminal view alike: its session is
 *  still taken, so a Resume would run it twice and a client must not offer one. */
export abstract class OrcaRuntimeWithAgentSuspension extends OrcaRuntimeWithWindowOwnership {
  /** Each terminal's stopped agents, one per job, oldest first: a Ctrl+Z's finish mark retires the launch that
   *  named it, and a second agent stopped in the same shell must not release the first one's hold. */
  private readonly suspendedAgents = new Map<string, StoppedAgent[]>()
  /** The agent a finish mark found, read before the mark retires its launch. */
  private readonly agentAtFinish = new Map<string, PaneAgent | null>()
  private readonly readHookAgentProcess: ((paneKey: string) => AgentProcessIdentity | null) | null

  constructor(...args: ConstructorParameters<typeof OrcaRuntimeWithWindowOwnership>) {
    super(...args)
    this.readHookAgentProcess = args[2]?.readHookAgentProcess ?? null
  }

  protected override retirePtyAgentLaunchAuthority(ptyId: string, confirmedExit?: boolean): void {
    if (confirmedExit) {
      this.agentAtFinish.set(ptyId, this.agentOfPty(ptyId))
    }
    super.retirePtyAgentLaunchAuthority(ptyId, confirmedExit)
  }

  /** Only a stop's mark is dated: its moment orders a later agent's start against the stop. */
  protected override finishMarkMoment(exitCode: number | null): StopMoment {
    return isChatAgentSuspension(exitCode) ? stopMomentNow() : {}
  }

  protected override onShellCommandFinished(
    ptyId: string,
    exitCode: number | null,
    markedAt: StopMoment
  ): void {
    const agent = this.agentAtFinish.get(ptyId) ?? this.agentOfPty(ptyId)
    this.agentAtFinish.delete(ptyId)
    super.onShellCommandFinished(ptyId, exitCode, markedAt)
    if (agent && isChatAgentSuspension(exitCode)) {
      const stopped = { ...agent, stoppedAt: markedAt }
      // The same job stopped again (`fg`, then Ctrl+Z before any read), proven by process or conversation, replaces
      // its own record.
      const others = this.stoppedJobs(ptyId).filter((job) => !isSameJob(job, stopped))
      this.suspendedAgents.set(ptyId, [...others, stopped])
    }
  }

  protected override noteCommandStarted(ptyId: string): void {
    super.noteCommandStarted(ptyId)
    const jobs = this.stoppedJobs(ptyId)
    for (const stopped of jobs) {
      if (stopped.process) {
        continue
      }
      stopped.commandSince = true
      // `fg` starts a command too: once the agent itself is in front its next finish is a real exit. Another
      // program (vim) leaves it stopped, and its finish is never read as the agent's. Fixed here, so a sibling's
      // end during this command's reads cannot make it clear a second hold.
      stopped.soleAtCommand = isOnlyJobOfAgent(jobs, stopped)
      if (!stopped.soleAtCommand) {
        continue
      }
      void this.clearIfAgentInFront(ptyId, stopped).then((cleared) => {
        if (!cleared) {
          setTimeout(() => void this.clearIfAgentInFront(ptyId, stopped), FG_REREAD_MS).unref?.()
        }
      })
    }
  }

  /** The hook server proved the pane's agent gone: its process, probed again at a later mark (`kill %1`), or the
   *  shell alone. Where no host can prove it (SSH, WSL) the stop's own mark stands as an exit, so only a command
   *  started since then lets the proof end the stop. A stopped job with no process ends only on a proof naming no
   *  process and the job's own conversation: anything else may be another agent's end, and a lost hold runs it twice. */
  override observeWorkerAgentExit(paneKey: string, endedProcess?: AgentProcessIdentity): void {
    const endedSession = this.paneConversation(paneKey)
    super.observeWorkerAgentExit(paneKey, endedProcess)
    const handle = this.getTerminalHandleForPaneKey(paneKey)
    const ptyId = handle ? this.resolveLeafForHandle(handle)?.ptyId : undefined
    const jobs = ptyId ? this.stoppedJobs(ptyId) : []
    if (!ptyId || jobs.length === 0) {
      return
    }
    if (jobs.some((job) => job.process)) {
      void this.judgeStoppedProcess(ptyId)
    }
    if (endedProcess) {
      return
    }
    for (const job of jobs) {
      if (!job.process && job.commandSince && job.sessionId && job.sessionId === endedSession) {
        this.endStoppedJob(ptyId, job, 'exited')
      }
    }
  }

  /** While a stop holds the terminal its holds answer, not one read: `fg` of one of two stopped jobs must not let
   *  the watchdog take the pane as running, and that job's exit must not read as the pane's agent gone. Its own
   *  process ends a hold where known; else its name in front, which Windows and an interpreter (node) never give,
   *  so those stay stopped until an exit. */
  protected async readAgentForeground(
    ptyId: string,
    agent: TuiAgent,
    stopped: boolean
  ): Promise<LaunchedAgentForeground> {
    if (this.stoppedJobs(ptyId).length > 0) {
      // A missed `fg` read is retried here, so a resumed agent's hold cannot outlast it.
      await Promise.all(
        this.stoppedJobs(ptyId)
          .filter((job) => !job.process && job.soleAtCommand)
          .map((job) => this.clearIfAgentInFront(ptyId, job))
      )
      if (await this.judgeStoppedProcess(ptyId)) {
        return 'unknown'
      }
      return this.readLaunchedAgentForeground(ptyId, agent)
    }
    return stopped
      ? readExactAgentForeground(this, this.ptyController, ptyId, agent)
      : this.readLaunchedAgentForeground(ptyId, agent)
  }

  /** Whether a stopped agent still holds its session: stopped, running behind the shell, unreadable, or known
   *  only by name. Back in front of its terminal or gone ends that job's stop. */
  private async judgeStoppedProcess(ptyId: string): Promise<boolean> {
    await Promise.all(
      this.stoppedJobs(ptyId).map(async (stopped) => {
        if (!stopped.process) {
          return
        }
        let front: boolean | undefined
        const verdict = await probeAgentProcessPresence(stopped.process, async (pid) => {
          const observed = await readHostAgentProcess(pid)
          front = observed.verdict === 'live' ? observed.foreground : undefined
          return observed
        })
        // A stopped process reads as unverifiable, as does one the host cannot read: both keep the stop. A
        // running one holds its session still until it is in front: `bg` runs it behind the shell, and a host
        // without groups (Windows) cannot tell.
        if (verdict === 'unverifiable' || (verdict === 'live' && front !== true)) {
          return
        }
        this.endStoppedJob(ptyId, stopped, verdict === 'live' ? 'resumed' : 'exited')
      })
    )
    return this.stoppedJobs(ptyId).length > 0
  }

  private async clearIfAgentInFront(ptyId: string, stopped: StoppedAgent): Promise<boolean> {
    if (!this.stoppedJobs(ptyId).includes(stopped)) {
      return true
    }
    const foreground = await readExactAgentForeground(
      this,
      this.ptyController,
      ptyId,
      stopped.agent
    ).catch(() => 'unknown' as const)
    const jobs = this.stoppedJobs(ptyId)
    if (!jobs.includes(stopped)) {
      return true
    }
    if (foreground !== 'agent' || !stopped.soleAtCommand || !isOnlyJobOfAgent(jobs, stopped)) {
      return false
    }
    this.endStoppedJob(ptyId, stopped, 'resumed')
    return true
  }

  /** One job's stop ends; the terminal's suspension ends with its last. */
  private endStoppedJob(ptyId: string, stopped: StoppedAgent, how: 'resumed' | 'exited'): void {
    const jobs = this.stoppedJobs(ptyId)
    if (!jobs.includes(stopped)) {
      return
    }
    const rest = jobs.filter((job) => job !== stopped)
    if (rest.length > 0) {
      this.suspendedAgents.set(ptyId, rest)
      return
    }
    this.suspendedAgents.delete(ptyId)
    if (how === 'resumed') {
      this.onSuspendedAgentResumed(ptyId)
    } else {
      this.onSuspendedAgentExited(ptyId)
    }
  }

  private stoppedJobs(ptyId: string): StoppedAgent[] {
    return this.suspendedAgents.get(ptyId) ?? []
  }

  /** The stopped agent is in front again. */
  protected onSuspendedAgentResumed(_ptyId: string): void {}

  /** The stopped agent ended without coming back to the front. */
  protected onSuspendedAgentExited(_ptyId: string): void {}

  protected override isPaneAgentSuspended(ptyId: string): Promise<boolean> {
    return this.judgeStoppedProcess(ptyId)
  }

  override async getTerminalAgentStatus(...args: StatusArgs): Promise<RuntimeTerminalAgentStatus> {
    const status = await super.getTerminalAgentStatus(...args)
    const ptyId = this.resolveLiveLeafForHandle(args[0])?.ptyId
    return ptyId && (await this.judgeStoppedProcess(ptyId))
      ? { ...status, suspended: true }
      : status
  }

  override onPtyExit(...args: Parameters<Runtime['onPtyExit']>): ReturnType<Runtime['onPtyExit']> {
    this.suspendedAgents.delete(args[0])
    this.agentAtFinish.delete(args[0])
    return super.onPtyExit(...args)
  }

  /** The agent Orca launched in this local terminal, or the one a live status row names: an exited agent's
   *  resume-only row must not make a later command's Ctrl+Z look like the agent's. With it, the process this
   *  host's hooks reported for it. */
  private agentOfPty(ptyId: string): PaneAgent | null {
    const pty = isRemoteRuntimePtyId(ptyId) ? undefined : this.ptysById.get(ptyId)
    if (!pty) {
      return null
    }
    const paneKey = this.paneOfPty(pty).paneKey
    const row = paneKey
      ? this.getAgentStatusRowsForPane(paneKey).find(
          (candidate) =>
            isTuiAgent(candidate.agentType) &&
            (!pty.launchAgent || candidate.agentType === pty.launchAgent) &&
            isLiveObservation(candidate)
        )
      : undefined
    const agent = pty.launchAgent ?? (row && isTuiAgent(row.agentType) ? row.agentType : null)
    if (!agent) {
      return null
    }
    const process = paneKey ? (this.readHookAgentProcess?.(paneKey) ?? null) : null
    return {
      agent,
      process,
      sessionId: row?.providerSession?.id ?? null,
      commandSince: false,
      soleAtCommand: false
    }
  }

  /** The conversation the pane's agent row names, live or kept for its resume. */
  private paneConversation(paneKey: string): string | null {
    return (
      this.getAgentStatusRowsForPane(paneKey).find((row) => isTuiAgent(row.agentType))
        ?.providerSession?.id ?? null
    )
  }
}

/** Its own process tells a job apart. An earlier record without one is the same agent stopped again, which may
 *  now name its process, only when both name one conversation and that process already ran when it stopped. Start
 *  order alone proves nothing (`claude &` started first), and without that proof both holds stay: a stale one
 *  refuses a Resume, a lost one lets it run a stopped agent twice. */
function isSameJob(earlier: StoppedAgent, later: StoppedAgent): boolean {
  if (earlier.process && later.process) {
    return isSameAgentProcess(earlier.process, later.process)
  }
  return (
    !earlier.process &&
    earlier.agent === later.agent &&
    earlier.sessionId !== null &&
    earlier.sessionId === later.sessionId &&
    (!later.process || agentProcessStartedBefore(later.process, earlier.stoppedAt))
  )
}

/** A name in front proves which job came back only when no other job of that agent is stopped (`fg %1` may bring
 *  back any of them, one with its own process too). Ambiguous holds stay until each one's own exit is proven. */
function isOnlyJobOfAgent(jobs: StoppedAgent[], stopped: StoppedAgent): boolean {
  return jobs.every((job) => job === stopped || job.agent !== stopped.agent)
}
