import {
  terminalExitError,
  terminalStartError,
  type TerminalStartFailure
} from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import { terminalAttachResult } from '#shared/terminal/pty/lifecycle/terminal-attach-result'
import type { AdoptStablePaneResult } from './spawn-types'
import type { StartupCwdFallback } from '#shared/shell/launch/startup-cwd-fallback'
import type { SleepingAgentLaunchConfig } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { StablePaneOwner } from '../pane/stable-owner'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'

/** One host result; reply adapters never decide how the owning operation settles. */
export type PtySpawnOutcome = {
  kind: 'committed' | 'adopted' | 'registration-exited'
  terminalStartFailure?: TerminalStartFailure
  owner?: StablePaneOwner
  result: PtySpawnResult & {
    savedStartupCwd?: string
    startupCwdFallback?: StartupCwdFallback
    stablePaneOwner?: { handle: string; tabId: string; leafId: string }
    launchConfig?: SleepingAgentLaunchConfig
    agentResumeUnavailable?: true
    /** The backend process that gave this answer; absent in normal mode. */
    backendRun?: string
    /** The shell the window may number input for; absent while the terminal service cannot. */
    inputShell?: string
  }
}

export function requireAcceptedSpawn(
  outcome: PtySpawnOutcome,
  refusalCode = 'agent_session_exited_during_start'
): PtySpawnOutcome['result'] {
  if (outcome.kind === 'registration-exited') {
    const failure = outcome.terminalStartFailure
    throw failure
      ? terminalStartError(refusalCode, failure.cause, failure.incarnationId)
      : terminalExitError(refusalCode)
  }
  return outcome.result
}

export function adoptedOutcome(adopted: AdoptStablePaneResult): PtySpawnOutcome {
  return {
    ...(adopted.outcome ?? { kind: 'adopted' }),
    result: terminalAttachResult(adopted.result),
    owner: adopted.owner
  }
}
