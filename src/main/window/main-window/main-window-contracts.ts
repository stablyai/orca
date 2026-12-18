import type { KeybindingOverrides } from '../../../shared/keybindings/types'
import type { LowCommitOomVerdict } from '../../crash-reporting/recovery/low-commit-oom-recovery-gate'
import type { RendererLivenessAtDeath } from '../renderer-recovery/renderer-liveness-at-death'

/** Automatic recovery vs the prompt's manual Reload; they must not share one breadcrumb name. */
export type RecoveryReloadTrigger = 'automatic' | 'manual-retry'

/** How far a load got. Ranked, so an attempt's milestone only ever moves forward. */
export type RecoveryReloadMilestone = 'none' | 'committed' | 'dom-ready'

export type RecoveryExhaustionCause =
  | 'crash-loop'
  | 'reload-stalled'
  | 'launch-failed'
  | 'low-commit'

/** Breaker escalation has no load attempt, only the crash that exhausted recovery. */
export type RecoveryPromptSubject = {
  details: Electron.RenderProcessGoneDetails
  recentRecoveryCount: number
}

export type RendererRecoveryReloadWatchdog = {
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

/** Per-load outcome from Electron's load promise, which is scoped to that one load unlike `did-finish-load`. */
export type MainWindowLoadObserver = {
  onLoaded?: () => void
  onError?: (error: Error) => void
}

export type MainWindowOpenOptions = Pick<
  CreateMainWindowOptions,
  'revealOnDidFinishLoad' | 'revealInBackground'
> & { loadObserver?: MainWindowLoadObserver }

export type CreateMainWindowOptions = {
  /** Returns true when a manual app.quit() (Cmd+Q) is in progress, so the renderer skips the running-process confirm dialog. */
  getIsQuitting?: () => boolean
  /** Clear the quit latch if renderer beforeunload vetoes app.quit. */
  onQuitAborted?: () => void
  /** Freeze ownership state on Windows session-end alongside window-list persistence. */
  onSessionEnd?: () => void
  onRendererProcessGone?: (
    details: Electron.RenderProcessGoneDetails,
    webContentsId: number,
    liveness: RendererLivenessAtDeath
  ) => void
  /** Intentional update/quit teardown must not trigger renderer recovery. */
  shouldRecoverRenderer?: (
    details: Electron.RenderProcessGoneDetails,
    webContentsId: number
  ) => boolean
  /** Async gate before issuing a recovery reload or escalation (e.g. installed bundle check). */
  canRecoverRenderer?: () => Promise<boolean>
  /** Lets an owner that vetoed recovery via shouldRecoverRenderer hand it back later. */
  subscribeRendererRecoveryResume?: (resume: () => void) => () => void
  /** Surface breaker exhaustion or a recovery load that produced no document. */
  onRendererRecoveryExhausted?: (info: {
    details: Electron.RenderProcessGoneDetails
    webContentsId: number
    recentRecoveryCount: number
    cause?: RecoveryExhaustionCause
    /** Set with cause 'low-commit': the Windows commit reading that stopped the auto-reload. */
    lowCommit?: LowCommitOomVerdict
    /** Watch manual retries too so a second stall can raise the prompt again. */
    retry: () => void
  }) => void
  /** Defer renderer load until IPC handlers are registered, or eager renderer calls race into missing channels. */
  deferLoad?: boolean
  /** Reveal after load instead of first paint when startup must show the shell before slower renderer work. */
  revealOnDidFinishLoad?: boolean
  /** Show without taking the foreground: `orca open` asked, not the user. */
  revealInBackground?: boolean
  title?: string
  getKeybindings?: () => KeybindingOverrides | undefined
  /** Published with the `getKeybindings` map; absent = floating chords stay with the page. */
  getFloatingWorkspaceShortcutsActive?: () => boolean
  onBeforeReload?: (options: { ignoreCache: boolean; webContentsId: number }) => void
  /** Spare live PTYs from orphan sweeping until recovery restore (#5787); distinguish manual retries from automatic-recovery breadcrumbs. */
  onBeforeRecoveryReload?: (webContentsId: number, trigger: RecoveryReloadTrigger) => void
  /** Pair load outcomes with reload-intent breadcrumbs so stalled and landed attempts are distinguishable. */
  onRecoveryReloadOutcome?: (outcome: {
    status: 'loaded' | 'timeout' | 'failed'
    attempt: number
    elapsedMs: number
    /** How far the load got: 'none' is the blank-window field failure, anything else a document that then hung. */
    progress?: RecoveryReloadMilestone
    /** True when the load landed after the recovery prompt was already raised — the recovery worked. */
    afterPrompt?: boolean
    /** True when a later navigation replaced this load: elapsedMs then measures the replacement, not the reload. */
    superseded?: boolean
    /** ERR_* only; Electron load-error messages embed private URLs. */
    errorCode?: string
  }) => void
}
