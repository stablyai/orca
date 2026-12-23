import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { sameAgentIdentity } from '../../../../shared/agent-status/title/agent-title-owner'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

const foregroundObservationGenByPty = new WeakMap<RuntimePtyWorktreeRecord, number>()

export function getPtyForegroundObservationGen(
  pty: RuntimePtyWorktreeRecord | null | undefined
): number {
  return pty ? (foregroundObservationGenByPty.get(pty) ?? 0) : 0
}

export function notePtyForegroundAgentObserved(pty: RuntimePtyWorktreeRecord): void {
  foregroundObservationGenByPty.set(pty, getPtyForegroundObservationGen(pty) + 1)
}

export type PtyAgentIdentitySnapshot = Pick<
  RuntimePtyWorktreeRecord,
  'launchAgent' | 'launchCommandAgent' | 'foregroundAgent'
>

export function snapshotPtyAgentIdentity(pty: RuntimePtyWorktreeRecord): PtyAgentIdentitySnapshot {
  return {
    launchAgent: pty.launchAgent,
    launchCommandAgent: pty.launchCommandAgent,
    foregroundAgent: pty.foregroundAgent
  }
}

export function clearSnapshottedRetiredPtyAgentIdentity(
  pty: RuntimePtyWorktreeRecord,
  snapshot: PtyAgentIdentitySnapshot,
  foregroundGen: number
): boolean {
  if (getPtyForegroundObservationGen(pty) !== foregroundGen) {
    return false
  }
  let changed = false
  if (snapshot.launchAgent !== null && pty.launchAgent === snapshot.launchAgent) {
    pty.launchAgent = null
    changed = true
  }
  if (
    snapshot.launchCommandAgent !== null &&
    pty.launchCommandAgent === snapshot.launchCommandAgent
  ) {
    pty.launchCommandAgent = null
    changed = true
  }
  if (snapshot.foregroundAgent !== null && pty.foregroundAgent === snapshot.foregroundAgent) {
    pty.foregroundAgent = null
    changed = true
  }
  return changed
}

export function clearRetiredPtyLaunchIdentity(
  pty: RuntimePtyWorktreeRecord,
  confirmedExit: boolean | undefined,
  shellProven = false
): boolean {
  let changed = false
  const matchesLaunch = (candidate: TuiAgent | null) =>
    candidate !== null &&
    pty.foregroundAgent !== null &&
    sameAgentIdentity(pty.foregroundAgent, candidate)
  if (
    pty.foregroundAgent !== null &&
    (confirmedExit === undefined ||
      (confirmedExit === true &&
        shellProven &&
        (matchesLaunch(pty.launchAgent) || matchesLaunch(pty.launchCommandAgent))))
  ) {
    pty.foregroundAgent = null
    changed = true
  }
  if (pty.launchAgent !== null) {
    pty.launchAgent = null
    changed = true
  }
  if (pty.launchCommandAgent !== null) {
    pty.launchCommandAgent = null
    changed = true
  }
  return changed
}
