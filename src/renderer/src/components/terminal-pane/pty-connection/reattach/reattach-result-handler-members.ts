import type { PtyConnectResult } from '../../pty-transport/pty-transport-types'
import type { ColdRestoreAgentResumeStartup } from '../startup/fresh-spawn-types'
import type { TerminalLaunchContext } from '../startup/terminal-launch-result-policy'

export type ReattachResultHandler = {
  handleReattachResult: (
    result: PtyConnectResult | string | void,
    staleSessionId?: string | null,
    coldRestoreStartup?: ColdRestoreAgentResumeStartup | null,
    attemptGeneration?: number,
    launchContext?: TerminalLaunchContext,
    /** The attempt was an unasked restore, so a fresh start it falls back to is one too. */
    passiveRestore?: boolean
  ) => Promise<boolean>
}
