import type { PtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { RuntimeTerminalSummary } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { PtyRegistrationClaim } from '../records/runtime-terminal-state-records'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { PtyHost } from './pty-host-contract'

/** A terminal's end, read before its record and claim are cleared. */
export type PtyBudgetExit = {
  processSource?: string
  launchToken: string | null
  claim?: PtyRegistrationClaim
  incarnationId: string | null
  observedAt: number
}

/** Which terminals and workers a bot's daily budget cannot meter, from their start to their proven end. */
export type PtyBudgetCoverage = {
  assertLaunchAllowed(workspaceId: string): Promise<void>
  /** Returns how to undo the record when the process never started. */
  beginLaunch(
    workspaceId: string,
    sourceId: string,
    inherited?: readonly string[]
  ): Promise<() => Promise<void>>
  activeSource(
    ptyId: string,
    incarnationId: string | null | undefined,
    listed?: RuntimeTerminalSummary
  ): string | null
  /** Remembers which process a listing named, as it can end before the listing is used. */
  captureListed(terminal: RuntimeTerminalSummary): RuntimeTerminalSummary
  captureExit(ptyId: string, incarnationId?: string): PtyBudgetExit
  noteExit(exit: PtyBudgetExit, paneKeys: ReadonlySet<string>, certified: boolean): void
  noteRegistrationClaim(claim: PtyRegistrationClaim): void
  bindRegistrationToken(
    ptyId: string,
    incarnationId: PtyIncarnationId | undefined,
    launchToken: string | undefined
  ): void
  settleRegistrationReplyExit(
    claim: PtyRegistrationClaim | undefined,
    result: PtySpawnResult | null
  ): void
  refreshDispatch(dispatchId: string): void
}

export type PtyBudgetCoverageDeps = {
  host: RuntimeHost
  records: TerminalRecords
  ptyHost: PtyHost
}
