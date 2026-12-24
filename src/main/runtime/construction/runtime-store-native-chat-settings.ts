import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

export type RuntimeStoreNativeChatSettings = Partial<
  Pick<
    GlobalSettings,
    | 'nativeChatAutoName'
    | 'nativeChatResumeWorkOnRestart'
    | 'nativeChatProviders'
    | 'nativeChatSessionOptions'
    | 'nativeChatPermissionMode'
    | 'nativeChatQueueFollowUps'
    | 'nativeChatCiResultLines'
    | 'nativeChatAutoContinueAfterUsageLimit'
    | 'nativeChatIdleStopMinutes'
    | 'nativeChatIdleCompaction'
    | 'nativeChatBackgroundCompaction'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
    | 'nativeChatGentleSteer'
    | 'nativeChatClaudeArtifactTool'
    | 'nativeChatInlineVisuals'
  >
>
