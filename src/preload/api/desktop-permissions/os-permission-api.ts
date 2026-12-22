import type { ComputerBatchApprovedApp } from '../../../shared/computer/computer-batch-types'
import type {
  ComputerUsePermissionId,
  ComputerUsePermissionResetResult,
  ComputerUsePermissionSetupResult,
  ComputerUsePermissionStatusResult
} from '../../../shared/computer/computer-use-permissions-types'
import type {
  DeveloperPermissionId,
  DeveloperPermissionRequestResult,
  DeveloperPermissionState,
  LocalNetworkConnectionTestResult
} from '../../../shared/app-lifecycle/permissions/developer-permissions-types'
import type {
  NotificationAttentionAcknowledgement,
  NotificationDeliveryProbeResult,
  NotificationDismissResult,
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationPermissionStatusResult,
  NotificationSoundResult,
  StructuredNotificationRead
} from '../../../shared/notifications/notification-settings-types'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalCursor } from '../../../shared/agent-session/journal/agent-session-journal-identity'

export type NotificationsApi = {
  getDesktopAwayState: () => Promise<boolean | undefined>
  dispatch: (args: NotificationDispatchRequest) => Promise<NotificationDispatchResult>
  acknowledgeAttention: (
    acknowledgement: NotificationAttentionAcknowledgement,
    executionHost?: NotificationDispatchRequest['executionHost']
  ) => Promise<NotificationDismissResult>
  /** `paneKeys` also retires every id main announced for those subjects. */
  dismiss: (
    ids: string[],
    paneKeys?: string[],
    reads?: StructuredNotificationRead[]
  ) => Promise<NotificationDismissResult>
  /** The remote host owning this session reports no prompt pending; retires relayed prompt alerts. */
  settleStructuredPrompts: (
    scope: AgentSessionExecutionLocation,
    sessionId: string,
    executionHost?: NotificationDispatchRequest['executionHost'],
    /** The newest settled prompt's journal position; a prompt raised later keeps its banner. */
    journalCursor?: AgentJournalCursor
  ) => Promise<void>
  structuredChatClosed: (paneKey: string) => Promise<void>
  openSystemSettings: () => Promise<void>
  getPermissionStatus: () => Promise<NotificationPermissionStatusResult>
  probeDelivery: (args?: { force?: boolean }) => Promise<NotificationDeliveryProbeResult>
  playSound: (options?: { force?: boolean; volume?: number }) => Promise<NotificationSoundResult>
  /** Main showed a banner silent for a sound chosen in Settings; play it here. */
  onPlayRequested: (callback: (soundId: string, volume: number) => void) => () => void
}

export type MacosTccPromptsApi = {
  /** Fires once macOS has raised its Nth consent dialog naming Orca (#9756). */
  onThreshold: (callback: (payload: { promptCount: number }) => void) => () => void
  consumePending: () => Promise<{ claimId: number; promptCount: number } | null>
  acknowledgePending: (claimId: number) => Promise<void>
  releasePending: (claimId: number) => Promise<void>
  dismiss: () => Promise<void>
}

export type DeveloperPermissionsApi = {
  getStatus: () => Promise<DeveloperPermissionState[]>
  request: (args: { id: DeveloperPermissionId }) => Promise<DeveloperPermissionRequestResult>
  openSettings: (args: { id: DeveloperPermissionId }) => Promise<void>
  testLocalNetworkConnection: (args: {
    host: string
    port: number
  }) => Promise<LocalNetworkConnectionTestResult>
}

export type ComputerUsePermissionsApi = {
  getStatus: () => Promise<ComputerUsePermissionStatusResult>
  openSetup: (args?: { id?: ComputerUsePermissionId }) => Promise<ComputerUsePermissionSetupResult>
  reset: () => Promise<ComputerUsePermissionResetResult>
  /** Apps the user allowed step batches to control. There is no call that adds one. */
  listBatchApprovedApps: () => Promise<ComputerBatchApprovedApp[]>
  removeBatchApprovedApp: (bundleId: string) => Promise<ComputerBatchApprovedApp[]>
}
