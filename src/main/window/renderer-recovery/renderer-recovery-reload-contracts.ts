import type { BrowserWindow } from 'electron'

import type { LowCommitOomVerdict } from '../../crash-reporting/recovery/low-commit-oom-recovery-gate'
import type {
  CreateMainWindowOptions,
  MainWindowLoadObserver
} from '../main-window/main-window-contracts'

/** Automatic recovery vs the prompt's manual Reload; they must not share one breadcrumb name. */
export type RecoveryReloadTrigger = 'automatic' | 'manual-retry'

/** How far a load got. Ranked, so an attempt's milestone only ever moves forward. */
export type RecoveryReloadMilestone = 'none' | 'committed' | 'dom-ready'

export type RecoveryExhaustionCause =
  | 'crash-loop'
  | 'reload-stalled'
  | 'launch-failed'
  | 'low-commit'

export type DeferredLaunch = {
  current: () => boolean
  resume: () => void
}

export type RendererRecoveryReloadWatchdog = {
  /** A failed launch can follow an OOM. Leave the next reload to the open low-memory prompt. */
  deferLaunchForLowCommitPrompt: (launch: DeferredLaunch) => boolean
  /** Issues a recovery reload and arms the stall watchdog. */
  issue: (
    details: Electron.RenderProcessGoneDetails,
    recentRecoveryCount: number,
    trigger?: RecoveryReloadTrigger
  ) => void
  /** Raises the recovery prompt at most once: a native message box cannot be dismissed, so a second one stacks. */
  escalate: (
    subject: RecoveryPromptSubject,
    cause: RecoveryExhaustionCause,
    lowCommit?: LowCommitOomVerdict
  ) => void
  /** Only superseded loads use global finish events; normal attempts settle through their own promises so stale events/error pages cannot fake success. */
  notifyDocumentLoaded: () => void
  /** Restarts the stall budget after a suspend froze the timer mid-load. */
  notifySystemResume: () => void
  clear: () => void
}

export type RecoveryReload = {
  trigger: RecoveryReloadTrigger
  attempt: number
  details: Electron.RenderProcessGoneDetails
  recentRecoveryCount: number
  /** Never rewritten: the elapsedMs a crash bundle reads has to stay time-since-issue. */
  issuedAt: number
  /** Absolute deadline. A suspend pushes it out; a milestone cannot. */
  capAt: number
  milestone: RecoveryReloadMilestone
  progressedSinceArm: boolean
  /** Chromium aborted this load for a later navigation, which now owns the outcome. */
  superseded: boolean
  deferredLaunch?: boolean
  protectReplacementPtys?: boolean
  retryVetoUntil?: number
  exitRecovery?: 'retry' | 'replacement' | 'waiting' | 'followup'
}

export type RecoveryReloadSeed = Pick<
  RecoveryReload,
  'attempt' | 'details' | 'recentRecoveryCount' | 'deferredLaunch'
>
/** Breaker escalation has no load attempt, only the crash that exhausted recovery. */
export type RecoveryPromptSubject = Pick<RecoveryReload, 'details' | 'recentRecoveryCount'> & {
  launchState?: () => 'exhausted' | 'recovered' | 'superseded'
}

export type ReloadWatchdogOptions = {
  /** True when a renderer death has already queued its own recovery, which then owns the next load. */
  isRecoveryPending: () => boolean
  canRetryLaunch: () => boolean
  isWindowClosing: () => boolean
  mainWindow: BrowserWindow
  opts?: CreateMainWindowOptions
  reloadMainWindow: (observer: MainWindowLoadObserver) => void
  rendererWebContentsId: number
}
