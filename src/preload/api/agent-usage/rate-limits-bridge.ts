import type { GeminiAppUsage } from '../../../shared/agent-usage/gemini-app-usage'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type {
  AntigravityTargetUsageRead,
  ClaudeRateLimitResetResult,
  CodexRateLimitResetResult,
  HeldTargetUsageLogins,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  TargetUsageReadProvider,
  RuntimeTargetUsageRead,
  UseClaudeResetGrantRequest
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageReadingsSnapshot } from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { PreloadApi } from '../../api-types'

export const rateLimitsApi = {
  readGeminiAppUsage: (): Promise<void> => ipcRenderer.invoke('rateLimits:readGeminiAppUsage'),
  watchGeminiApp: (receive: (usage: GeminiAppUsage) => void) => {
    const remove = subscribeToIpc(
      'rateLimits:geminiAppUpdate',
      (_event: Electron.IpcRendererEvent, value: GeminiAppUsage) => receive(value)
    )
    void ipcRenderer
      .invoke('rateLimits:watchGeminiApp')
      .catch(() => receive({ status: 'unavailable' }))
    return () => {
      remove()
      void ipcRenderer.invoke('rateLimits:unwatchGeminiApp').catch(() => {})
    }
  },
  get: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:get'),
  getReadings: (hostId?: string): Promise<UsageReadingsSnapshot> =>
    ipcRenderer.invoke('rateLimits:getReadings', hostId),
  refresh: (displayedAccounts?: readonly RuntimeTargetUsageProvider[]): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refresh', displayedAccounts),
  refreshOnOwnerReturn: (): Promise<void> => ipcRenderer.invoke('rateLimits:refreshOnOwnerReturn'),
  refreshCodexForTarget: (target: RateLimitRuntimeTarget): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refreshCodexForTarget', target),
  consumeCodexResetCredit: (): Promise<CodexRateLimitResetResult> =>
    ipcRenderer.invoke('rateLimits:consumeCodexResetCredit'),
  useClaudeResetGrant: (request: UseClaudeResetGrantRequest): Promise<ClaudeRateLimitResetResult> =>
    ipcRenderer.invoke('rateLimits:useClaudeResetGrant', request),
  refreshClaudeForTarget: (target: RateLimitRuntimeTarget): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refreshClaudeForTarget', target),
  fetchInactiveClaudeAccounts: (nativeChatPreview?: boolean, force?: boolean): Promise<void> =>
    ipcRenderer.invoke('rateLimits:fetchInactiveClaudeAccounts', nativeChatPreview, force),
  fetchInactiveCodexAccounts: (force?: boolean): Promise<void> =>
    ipcRenderer.invoke('rateLimits:fetchInactiveCodexAccounts', force),
  fetchInactiveAntigravityAccounts: (force?: boolean): Promise<void> =>
    ipcRenderer.invoke('rateLimits:fetchInactiveAntigravityAccounts', force),
  refreshGrok: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshGrok'),
  refreshKimi: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshKimi'),
  refreshCursor: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshCursor'),
  refreshCopilot: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshCopilot'),
  refreshOpenCodeGo: (): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refreshOpenCodeGo'),
  refreshZcode: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshZcode'),
  refreshDeepSeek: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:refreshDeepSeek'),
  refreshAntigravity: (): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refreshAntigravity'),
  readUsageForRuntimeTarget: (
    target: RateLimitRuntimeTarget,
    providers: TargetUsageReadProvider[],
    explicit?: boolean,
    heldLogins?: HeldTargetUsageLogins
  ): Promise<RuntimeTargetUsageRead | null> =>
    ipcRenderer.invoke(
      'rateLimits:readUsageForRuntimeTarget',
      target,
      providers,
      explicit,
      heldLogins
    ),
  readAntigravityUsageForTarget: (
    target: RateLimitRuntimeTarget,
    explicit?: boolean
  ): Promise<AntigravityTargetUsageRead | null> =>
    ipcRenderer.invoke('rateLimits:readAntigravityUsageForTarget', target, explicit),
  onUpdate: (callback: (state: RateLimitState) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: RateLimitState) => callback(state)
    return subscribeToIpc('rateLimits:update', listener)
  },
  onUsageUpdate: (callback: (updates: AccountUsageUpdate[]) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, updates: AccountUsageUpdate[]) =>
      callback(updates)
    return subscribeToIpc('rateLimits:usageUpdate', listener)
  }
} satisfies PreloadApi['rateLimits']
