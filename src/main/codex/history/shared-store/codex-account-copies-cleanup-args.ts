import type { findFilesWithAcl } from '../../../filesystem/macos-file-acl'
import type { findOpenFiles } from '../../../filesystem/open-file-check'
import type { CodexHistoryMoveOutcome } from '../../../telemetry/codex-history-move-telemetry'
import type { CodexAccountCopiesWorker } from './codex-account-copies-worker'

export type CleanUpCopiesArgs = {
  homes: string[]
  storeHome: string
  /**
   * The home's move outcome this run, asked before each step; null once it is no longer shared or
   * a pass is due. Stuck homes (busy, refused, incomplete, failed) keep every file.
   */
  moveOutcome: (accountHome: string) => CodexHistoryMoveOutcome | null
  shouldStop: () => boolean
  /** Aborted when the run is stopped: kills a running open-file probe at once. */
  stopSignal?: AbortSignal
  worker: CodexAccountCopiesWorker
  findOpen?: typeof findOpenFiles
  findAcl?: typeof findFilesWithAcl
  /** The longest Codex's lock coordination is held for one batch, from asking for it on. */
  lockHoldMs?: number
  /** How long past that a move may take to answer before its lock helper is killed. */
  lockSlackMs?: number
  /** Waits between steps (after each lock hold, and between homes). */
  pause?: (ms: number) => Promise<void>
  /** How long a step outside the locks may run past its deadline before the run is abandoned. */
  stepWaitMs?: number
  /** True while a move may hold Codex's lock: only then does a stop wait for the run. */
  onHold?: (holding: boolean) => void
  /** Called after any batch deleted a copy, so a stop midway still refreshes disk usage. */
  onDeleted?: () => void
  platform?: NodeJS.Platform
  /** Where Orca keeps account homes: the worker confirms each home is one of them. */
  managedAccountsRoot: string
  /** Picks the first home (the rest follow in order) and oversized turns. */
  random?: () => number
}
