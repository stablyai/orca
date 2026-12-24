import type {
  LiveAlertShowResult,
  LiveAlertsCapabilities
} from '../../modules/orca-live-alerts/src'

/**
 * What the live notification says about one agent. `unknown` is a tracked agent whose status went
 * stale with its terminal still open: it is neither running nor proven finished.
 */
export type LivePhase = 'working' | 'waiting' | 'done' | 'failed' | 'stopped' | 'unknown'

/** Why a waiting agent waits: a permission prompt (a tool is named) or a question. */
export type LiveNeed = 'approval' | 'input'

/** One agent row from a host's worktree.ps reply, reduced to what the notification needs. */
export type LiveAgent = {
  /** Unique across hosts: the paired host plus the pane. */
  key: string
  hostId: string
  hostName: string
  worktreeId: string
  /** The worktree's display name, else its branch. */
  workspace: string
  /** The `runtime:` server the workspace runs on; null for the desktop's own workspaces. */
  executionHost: string | null
  paneKey: string
  phase: LivePhase
  need: LiveNeed | null
  agentType: string | null
  prompt: string
  lastAssistantMessage: string | null
  toolName: string | null
  toolInput: string | null
  stateStartedAt: number
  updatedAt: number
}

/** The phases the native renderer knows (LiveAlertPayload.kt). */
export type LiveNotificationPhase = 'working' | 'waiting' | 'lingering' | 'final'

/** What the native module renders; field names match LiveAlertPayload.kt. */
export type LiveAlertPayload = {
  phase: LiveNotificationPhase
  title: string
  text: string
  subText: string | null
  /** Status-bar chip text on Android 16+, 7 characters or fewer. */
  chipText: string | null
  /** The Hide action's label; Android draws action titles, so it needs translating too. */
  hideLabel: string | null
  startedAt: number
  /** Finished agents in the session; null until a session has 2+ agents. */
  progress: number | null
  /** Session agent total; null until a session has 2+ agents. */
  progressMax: number | null
  indeterminate: boolean
  targetJson: string | null
}

/** Where a tap goes: the fields getNotificationNavigationTarget reads. */
export type LiveAlertTarget = {
  hostId: string
  worktreeId: string
  paneKey: string
  executionHost?: string
}

/** The Android bridge to modules/orca-live-alerts; live-alerts-native.ts is null elsewhere. */
export type LiveAlertsNativeAdapter = {
  capabilities(): LiveAlertsCapabilities | null
  show(payload: LiveAlertPayload): Promise<LiveAlertShowResult>
  finish(payload: LiveAlertPayload | null): Promise<void>
  cancel(): Promise<void>
  /** Proves the controller is still driving the session; the service ends a silent one. */
  heartbeat(): void
  subscribeTick(listener: () => void): () => void
  subscribeDismissed(listener: () => void): () => void
  /** The service's own watchdog ended the session, so the card is gone without a dismissal. */
  subscribeExpired(listener: () => void): () => void
  /** Whether a card is posted right now, so a resumed controller can reconcile its cache. */
  isShowing(): boolean
  /** Delivers the target the app was launched with first, then later taps. */
  subscribeTaps(listener: (target: unknown) => void): () => void
  openPromotionSettings(): void
  openAppNotificationSettings(): void
  openAppDetailsSettings(): void
}

export type { LiveAlertShowResult, LiveAlertsCapabilities }
