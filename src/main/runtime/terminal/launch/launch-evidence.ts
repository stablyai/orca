import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { SleepingAgentLaunchConfig } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { sameAgentIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import { sameOpenCodeStatusAgent } from '#shared/agent-status/identity/agent-status-identity'
import type { PtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { DaemonLaunchNote } from '../../../daemon/protocol/daemon-launch-note-protocol'

/** Main's word on whether a PTY's process still runs an Orca launch. Always replaced whole, so its
 *  identity fences an async check; never persisted, so a main restart starts unknown. */
export type LaunchEvidence =
  | { readonly kind: 'unknown'; readonly token?: string; readonly handedOver?: boolean }
  | {
      readonly kind: 'gone'
      /** After PTY exit no new command can inherit this process's token. */
      readonly ptyExited?: true
      readonly incarnationId: PtyIncarnationId | null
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
  incarnationId: PtyIncarnationId | null
  launchEvidence?: LaunchEvidence
  launchConfig?: SleepingAgentLaunchConfig | null
}

type HeldLaunch = { agent: TuiAgent; token: string; config: SleepingAgentLaunchConfig }

/** The recipe of the Orca launch running in this PTY's process as `agent`; a typed agent gets none.
 *  A wrapper launch (Claude agent teams) reports its wrapped agent, which is still that launch. */
export function heldLaunchConfig(
  pty: PtyLaunchFacts | null | undefined,
  agent: string | null | undefined
): SleepingAgentLaunchConfig | undefined {
  const evidence = pty?.launchEvidence
  return evidence?.kind === 'held' &&
    // A launch recorded before its process id was known belongs to the process until a replacement.
    (evidence.incarnationId === null || evidence.incarnationId === pty?.incarnationId) &&
    agent &&
    sameAgentIdentity(evidence.agent, agent)
    ? evidence.config
    : undefined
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

/** Main's word on the launch behind a reported conversation. The report's own token names that launch,
 *  so a report from another launch, or a held launch it does not name, leaves main unable to tell;
 *  a sleep-settled row is Orca's own annotation rather than an agent report, so main can't tell. */
export function conversationLaunchStatement(
  pty: PtyLaunchFacts | null | undefined,
  report: {
    agentType?: string | null
    launchToken?: string
    paneSleep?: AgentStatusIpcPayload['paneSleep']
  }
): SleepingAgentLaunchConfig | null | undefined {
  if (report.paneSleep) {
    return undefined
  }
  const evidence = pty?.launchEvidence
  if (evidence?.kind !== 'held') {
    return evidence?.kind === 'gone' && evidence.ptyExited
      ? undefined
      : launchStatement(pty, report.agentType)
  }
  const named = report.launchToken?.trim()
  if (!named || named !== evidence.token) {
    return undefined
  }
  return heldLaunchConfig(
    pty,
    report.agentType && sameOpenCodeStatusAgent(evidence.agent, report.agentType)
      ? evidence.agent
      : report.agentType
  )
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
      : { kind: 'gone', incarnationId: pty.incarnationId }
}

/** A finished command or confirmed exit; sticky for this process until a fresh launch. */
export function retireLaunch(
  pty: PtyLaunchFacts,
  incarnationId: PtyIncarnationId | null = pty.incarnationId,
  ptyExited = false
): void {
  const ended = pty.launchEvidence
  const exited =
    ptyExited ||
    (ended?.kind === 'gone' && ended.incarnationId === incarnationId && ended.ptyExited)
  pty.launchEvidence = {
    kind: 'gone',
    incarnationId,
    ...(exited ? { ptyExited: true } : {})
  }
  pty.launchConfig = null
}

/** Main saw this process's launch end; a reattach's own copy of the launch must not bring it back. */
export function isLaunchGone(pty: PtyLaunchFacts): boolean {
  const evidence = pty.launchEvidence
  return evidence?.kind === 'gone' && evidence.incarnationId === pty.incarnationId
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
    retireLaunch(pty, previous, true)
  }
}

/** A reattach to process `incarnationId` can't revive or replace what main proved about it. Else a
 *  retired note proves the launch gone; anything else is unknown, returned when a foreground check
 *  of the note may settle it. */
export function recordReattachedLaunch(
  pty: PtyLaunchFacts,
  incarnationId: PtyIncarnationId | undefined,
  note: DaemonLaunchNote | null | undefined
): LaunchEvidence | null {
  const current = pty.launchEvidence
  if (current && current.kind !== 'unknown' && current.incarnationId === (incarnationId ?? null)) {
    return null
  }
  if (note === null && incarnationId) {
    retireLaunch(pty, incarnationId)
    return null
  }
  // A finish can beat the foreground read. Keep the token for retirement only.
  const pending: LaunchEvidence = {
    kind: 'unknown',
    token: note?.launchToken,
    handedOver: note?.handoverPgid !== undefined
  }
  pty.launchEvidence = pending
  return note && incarnationId ? pending : null
}
