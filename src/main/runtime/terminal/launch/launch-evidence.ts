import { isClaudeCopy } from '../../../claude-accounts/profiles/routing/claude-copy-account-env'
import { claudeCopyHasOwnLogin } from '../../../providers/accounts/agent-copy-login'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type {
  AgentProviderSessionMetadata,
  SleepingAgentLaunchConfig,
  SleepingAgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { customAgentIdOfLaunch } from '#shared/agent-session/lifecycle/resume/custom-agent-resume'
import { recordLaunchConfigForStatus } from '#shared/agent-session/lifecycle/resume/agent-resume-record-from-status'
import { sameAgentIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'

/** Main's word on whether a PTY's process still runs an Orca launch. Always replaced whole, so its
 *  identity fences an async check; never persisted, so a main restart starts unknown. */
export type LaunchEvidence =
  | {
      readonly kind: 'unknown'
      readonly token?: string
      readonly handedOver?: boolean
      /** Billing only. Keep no environment values from an unconfirmed launch. */
      readonly claudeCopyOwnLogin?: boolean
    }
  | {
      readonly kind: 'gone'
      readonly incarnationId: PtyIncarnationId | null
      /** This shell started without a copy's environment. Unknown after a cold reattach. */
      readonly plainShell?: boolean
      /** The launch command's own exit status; absent when main can't tell. */
      readonly exitCode?: number
    }
  | {
      readonly kind: 'held'
      readonly incarnationId: PtyIncarnationId | null
      readonly agent: TuiAgent
      readonly token: string
      readonly config: SleepingAgentLaunchConfig
      /** Date.now() of a fresh launch; absent when a reattach proved it. */
      readonly startedAt?: number
    }

export type PtyLaunchFacts = {
  readonly isWsl?: boolean | null
  incarnationId: PtyIncarnationId | null
  launchEvidence?: LaunchEvidence
  launchConfig?: SleepingAgentLaunchConfig | null
}

type HeldLaunch = { agent: TuiAgent; token: string; config: SleepingAgentLaunchConfig }

/** The recipe of the Orca launch running in this PTY's process as `agent`; a typed agent gets none.
 *  A wrapper launch (Claude agent teams) reports its wrapped agent, and a resumed custom agent
 *  launches as Claude but reports its own id; both are still that launch. */
export function heldLaunchConfig(
  pty: PtyLaunchFacts | null | undefined,
  agent: string | null | undefined
): SleepingAgentLaunchConfig | undefined {
  const evidence = pty?.launchEvidence
  return evidence?.kind === 'held' &&
    // A launch recorded before its process id was known belongs to the process until a replacement.
    (evidence.incarnationId === null || evidence.incarnationId === pty?.incarnationId) &&
    agent &&
    (sameAgentIdentity(evidence.agent, agent) || customAgentIdOfLaunch(evidence.config) === agent)
    ? evidence.config
    : undefined
}

function hasOwnClaudeLogin(config: SleepingAgentLaunchConfig | undefined, isWsl: boolean): boolean {
  return !!config && isClaudeCopy(config.agentCopy) && claudeCopyHasOwnLogin(config.agentEnv, isWsl)
}

/** The terminal keeps its launch environment even while the foreground check is pending. */
export function terminalUsesClaudeCopyLogin(pty: PtyLaunchFacts | null | undefined): boolean {
  const evidence = pty?.launchEvidence
  return evidence?.kind === 'unknown'
    ? evidence.claudeCopyOwnLogin === true
    : hasOwnClaudeLogin(heldLaunchConfig(pty, 'claude'), pty?.isWsl === true)
}

/** Past this, a shell without command marks may be back in front of an exited agent. */
const LAUNCH_STARTING_MS = 10_000

/** A fresh launch of `agent` the shell may not have exec'd yet, so nothing on screen proves it. */
export function isLaunchStarting(pty: PtyLaunchFacts, agent: TuiAgent): boolean {
  const evidence = pty.launchEvidence
  return (
    evidence?.kind === 'held' &&
    evidence.startedAt !== undefined &&
    heldLaunchConfig(pty, agent) !== undefined &&
    Date.now() - evidence.startedAt < LAUNCH_STARTING_MS
  )
}

/** Main's word on this PTY's launch as `agent`: its recipe, null when none runs, undefined when main
 *  can't tell, so readers keep their earlier rule. */
export function launchStatement(
  pty: PtyLaunchFacts | null | undefined,
  agent: string | null | undefined
): SleepingAgentLaunchConfig | null | undefined {
  const evidence = pty?.launchEvidence
  // An update may have replaced a handed-over agent, so its launch counts as none until proven.
  const unsure = !evidence || (evidence.kind === 'unknown' && !evidence.handedOver)
  return unsure ? undefined : (heldLaunchConfig(pty, agent) ?? null)
}

export type ReportedLaunch = {
  agentType?: string
  launchToken?: string
  providerSession?: AgentProviderSessionMetadata
}

/** Main's word on the launch behind a report. One naming another launch than the held one keeps its
 *  conversation's own saved settings. So does a row `atRest` that names none: a held launch saves its
 *  settings with its first report, so other settings on that record are another launch's. */
export function reportedLaunchStatement(
  pty: PtyLaunchFacts | null | undefined,
  report: ReportedLaunch,
  saved: SleepingAgentSessionRecord | undefined,
  atRest = false
): SleepingAgentLaunchConfig | null | undefined {
  const statement = launchStatement(pty, report.agentType)
  const evidence = pty?.launchEvidence
  const { launchToken } = report
  if (evidence?.kind !== 'held' || launchToken === evidence.token || !(launchToken || atRest)) {
    return statement
  }
  return recordLaunchConfigForStatus(saved, report) ?? (launchToken ? null : statement)
}

export function holdLaunch(
  pty: PtyLaunchFacts,
  incarnationId: PtyIncarnationId | null,
  launch: HeldLaunch
): void {
  pty.launchEvidence = { kind: 'held', incarnationId, ...launch }
}

/** A freshly started process: its own launch is held, and any other process runs none. */
export function recordFreshLaunch(pty: PtyLaunchFacts, launch: Partial<HeldLaunch> = {}): void {
  const { agent, token, config } = launch
  pty.launchEvidence =
    agent && token && config
      ? {
          kind: 'held',
          incarnationId: pty.incarnationId,
          agent,
          token,
          config,
          startedAt: Date.now()
        }
      : { kind: 'gone', incarnationId: pty.incarnationId, plainShell: !config?.agentCopy }
}

/** A finished command or confirmed exit; sticky for this process until a fresh launch. */
export function retireLaunch(
  pty: PtyLaunchFacts,
  incarnationId: PtyIncarnationId | null = pty.incarnationId
): void {
  const previous = pty.launchEvidence
  const plainShell =
    previous && previous.kind !== 'unknown' && previous.incarnationId === incarnationId
      ? previous.kind === 'held'
        ? !previous.config.agentCopy
        : previous.plainShell
      : undefined
  pty.launchEvidence = { kind: 'gone', incarnationId, plainShell }
  pty.launchConfig = null
}

/** A job the shell reports as stopped (Ctrl-Z): 128 plus a stop signal, numbered 17-22 on macOS and Linux. */
function isStoppedJobStatus(exitCode: number): boolean {
  return exitCode >= 145 && exitCode <= 150
}

/** After a command mark retired the launch: the mark that ended a held launch has its status, and
 *  later marks are other commands'. */
export function recordLaunchExitCode(
  pty: PtyLaunchFacts & { launchHasMoreSteps?: boolean },
  before: LaunchEvidence | undefined,
  exitCode: number | null,
  commandStartSeen: boolean
): void {
  const gone = pty.launchEvidence
  if (
    gone?.kind !== 'gone' ||
    !gone.incarnationId ||
    !before ||
    before.kind === 'unknown' ||
    before.incarnationId !== gone.incarnationId
  ) {
    return
  }
  if (before.kind === 'gone') {
    pty.launchEvidence = { ...gone, exitCode: before.exitCode }
  } else if (
    // A mark with no command before it is a first prompt's.
    commandStartSeen &&
    !pty.launchHasMoreSteps &&
    exitCode !== null &&
    !isStoppedJobStatus(exitCode)
  ) {
    pty.launchEvidence = { ...gone, exitCode }
  }
}

/** Main saw this process's launch end; a reattach's own copy of the launch must not bring it back. */
export function isLaunchGone(pty: PtyLaunchFacts): boolean {
  const evidence = pty.launchEvidence
  return evidence?.kind === 'gone' && evidence.incarnationId === pty.incarnationId
}

export function isPlainShell(pty: PtyLaunchFacts | null): boolean {
  const evidence = pty?.launchEvidence
  return (
    evidence?.kind === 'gone' &&
    evidence.incarnationId === pty?.incarnationId &&
    evidence.plainShell === true
  )
}

/** Learning the first id of the same process binds its evidence; a new process can't still run its
 *  predecessor's launch, and the newcomer establishes its own. */
export function retireReplacedLaunch(pty: PtyLaunchFacts, next: PtyIncarnationId | null): void {
  const previous = pty.incarnationId
  const evidence = pty.launchEvidence
  if (!evidence || !next || previous === next) {
    return
  }
  if (!previous) {
    if (evidence.kind !== 'unknown' && evidence.incarnationId === null) {
      pty.launchEvidence = { ...evidence, incarnationId: next }
    }
    return
  }
  if (evidence.kind === 'unknown' || evidence.incarnationId !== next) {
    retireLaunch(pty, previous)
  }
}

/** A reattach to process `incarnationId` can't revive or replace what main proved about it. Else a
 *  retired note proves the launch gone; anything else is unknown. Returned when a foreground check
 *  may settle who runs there now. */
export function recordReattachedLaunch(
  pty: PtyLaunchFacts,
  incarnationId: PtyIncarnationId | undefined,
  note: DaemonLaunchNote | null | undefined,
  source: 'main' | 'pane'
): LaunchEvidence | null {
  const current = pty.launchEvidence
  if (current && current.kind !== 'unknown' && current.incarnationId === (incarnationId ?? null)) {
    return null
  }
  if (note === null && incarnationId) {
    retireLaunch(pty, incarnationId)
    return pty.launchEvidence ?? null
  }
  // A finish can beat the foreground read. Keep the token for retirement only. No pane may follow a
  // main attach to settle a handed-over launch, so there it stays as unsure as any other.
  const pending: LaunchEvidence = {
    kind: 'unknown',
    token: note?.launchToken,
    claudeCopyOwnLogin: hasOwnClaudeLogin(note?.launchConfig, pty.isWsl === true),
    handedOver: source === 'pane' && note?.handoverPgid !== undefined
  }
  pty.launchEvidence = pending
  return note && incarnationId ? pending : null
}
