import type {
  ClaudeAccountSelectionChange,
  ClaudeHostRunningSessionsMove,
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../shared/agent-accounts/managed-account-types'
import type { ClaudeHostSelectionChange } from '../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { AntigravityAccountSelectionChange } from '../../../shared/agent-accounts/antigravity/antigravity-account-types'
import type { CodexConfigSyncStatus } from '../../../shared/agent-accounts/codex/codex-config-sync-types'
import type {
  CopilotAccountStatus,
  CursorAccountStatus,
  GrokAccountStatus
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { ZcodePlanCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { MiniMaxCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/minimax-credentials-status'
import type { DeepSeekCredentialsStatus } from '../../../shared/agent-accounts/usage-credentials/deepseek-credentials-status'

import type {
  EndpointProfileAddInput,
  EndpointProfileSelectInput,
  EndpointProfilesState,
  EndpointProfileTestResult,
  EndpointProfileUpdateInput
} from '../../../shared/endpoint-profiles/endpoint-profile-types'

export type CodexAccountsApi = {
  list: () => Promise<CodexRateLimitAccountsState>
  add: (args?: {
    copyLink?: boolean
    runtime?: 'host' | 'wsl'
    wslDistro?: string | null
  }) => Promise<CodexRateLimitAccountsState>
  cancelPendingLogin: () => Promise<boolean>
  getPendingLoginUrl: () => Promise<string | null>
  onPendingLoginUrlChanged: (callback: (url: string | null) => void) => () => void
  reauthenticate: (args: {
    accountId: string
    /** Local-only: activate the re-authed account when its runtime lane had no selection. */
    activateIfSelectionWasEmpty?: boolean
  }) => Promise<CodexRateLimitAccountsState>
  remove: (args: { accountId: string }) => Promise<CodexRateLimitAccountsState>
  rename: (args: {
    accountId: string
    displayName: string | null
  }) => Promise<CodexRateLimitAccountsState>
  select: (args: {
    accountId: string | null
    runtime?: 'host' | 'wsl'
    wslDistro?: string | null
  }) => Promise<CodexRateLimitAccountsState>
  /** Live PTYs whose baked CODEX_HOME still points at a deselected account. */
  listStalePanes: (args: { ptyIds: string[] }) => Promise<
    {
      ptyId: string
      launchAccountId: string | null
      activeAccountId: string | null
    }[]
  >
  /** The selection lane each PTY launched from, keyed by pty id; unrecorded panes are absent. */
  listRecordedPaneLanes: (args: { ptyIds: string[] }) => Promise<Record<string, string>>
  /** Drops launch records so a dismissed prompt stays dismissed across restarts. */
  forgetStalePanes: (args: { ptyIds: string[] }) => Promise<void>
}

export type ClaudeAccountsApi = {
  list: () => Promise<ClaudeRateLimitAccountsState>
  add: (args?: {
    runtime?: 'host' | 'wsl'
    wslDistro?: string | null
    /** Copy the sign-in link instead of opening the default browser. */
    copyLink?: boolean
  }) => Promise<ClaudeRateLimitAccountsState>
  cancelPendingLogin: () => Promise<boolean>
  reauthenticate: (args: {
    accountId: string
    copyLink?: boolean
  }) => Promise<ClaudeRateLimitAccountsState>
  /** The pending sign-in's link once Claude hands it over; null if it ends without one. */
  waitForSignInLink: () => Promise<string | null>
  remove: (args: { accountId: string }) => Promise<ClaudeRateLimitAccountsState>
  rename: (args: {
    accountId: string
    displayName: string | null
  }) => Promise<ClaudeRateLimitAccountsState>
  select: (args: {
    accountId: string | null
    runtime?: 'host' | 'wsl'
    wslDistro?: string | null
  }) => Promise<ClaudeRateLimitAccountsState>
  /** This desktop's host moves the running Claude terminals its window doesn't hold. */
  moveUnheldRunningSessions?: (args: {
    change: ClaudeHostSelectionChange
    heldPtyIds: string[]
  }) => Promise<ClaudeHostRunningSessionsMove | undefined>
  onSelectedElsewhere?: (callback: (change: ClaudeAccountSelectionChange) => void) => () => void
}

export type AntigravityAccountsApi = {
  /** A CLI or another client switched agy's login on this desktop's host. */
  onSelectedElsewhere: (callback: (change: AntigravityAccountSelectionChange) => void) => () => void
}

export type GrokAccountsApi = {
  getStatus: () => Promise<GrokAccountStatus>
}

export type CursorAccountsApi = {
  getStatus: () => Promise<CursorAccountStatus | null>
}

export type CopilotAccountsApi = {
  getStatus: () => Promise<CopilotAccountStatus>
}

export type MinimaxCredentialsApi = {
  // configured remains cookie OR API key for existing callers.
  getStatus: () => Promise<MiniMaxCredentialsStatus>
  saveCookie: (cookie: string) => Promise<MiniMaxCredentialsStatus>
  clearCookie: () => Promise<MiniMaxCredentialsStatus>
  saveApiKey: (key: string) => Promise<MiniMaxCredentialsStatus>
  clearApiKey: () => Promise<MiniMaxCredentialsStatus>
}

export type ZcodePlanCredentialsApi = {
  // Report presence of the saved key and read-only CLI credentials without exposing either value.
  getStatus: () => Promise<ZcodePlanCredentialsStatus>
  saveApiKey: (key: string) => Promise<ZcodePlanCredentialsStatus>
  clearApiKey: () => Promise<ZcodePlanCredentialsStatus>
}

export type DeepSeekCredentialsApi = {
  // Report presence of the saved key and DEEPSEEK_API_KEY env fallback without exposing either value.
  getStatus: () => Promise<DeepSeekCredentialsStatus>
  saveApiKey: (key: string) => Promise<DeepSeekCredentialsStatus>
  clearApiKey: () => Promise<DeepSeekCredentialsStatus>
}

export type EndpointProfilesApi = {
  // Profiles come back with a key hint only; the key never reaches the renderer.
  getState: () => Promise<EndpointProfilesState>
  add: (input: EndpointProfileAddInput) => Promise<EndpointProfilesState>
  update: (input: EndpointProfileUpdateInput) => Promise<EndpointProfilesState>
  remove: (input: { id: string }) => Promise<EndpointProfilesState>
  select: (input: EndpointProfileSelectInput) => Promise<EndpointProfilesState>
  test: (input: { id: string }) => Promise<EndpointProfileTestResult>
}

export type CodexConfigSyncApi = {
  status: () => Promise<CodexConfigSyncStatus>
}
