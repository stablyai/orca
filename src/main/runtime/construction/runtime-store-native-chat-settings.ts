import type { GlobalSettings } from '../../../shared/settings/global-settings-types'

/** Native chat settings the runtime reads to run, name and resume chats. */
export type RuntimeNativeChatSettings = Partial<
  Pick<
    GlobalSettings,
    | 'nativeChatAutoName'
    | 'nativeChatResumeWorkOnRestart'
    | 'nativeChatAgentAutoRestart'
    | 'nativeChatProviders'
    | 'nativeChatSessionOptions'
    | 'nativeChatPermissionMode'
    | 'nativeChatQueueFollowUps'
    | 'nativeChatAutoContinueAfterUsageLimit'
    | 'nativeChatIdleStopMinutes'
    | 'nativeChatIdleCompaction'
    | 'nativeChatBackgroundCompaction'
    | 'nativeChatClaudeArtifactTool'
    | 'nativeChatInlineVisuals'
    | 'nativeChatInheritShellEnvironment'
    | 'nativeChatShellEnvironmentVariables'
  >
>
