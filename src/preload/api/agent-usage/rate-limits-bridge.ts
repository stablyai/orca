import type { TraeUsage } from '#shared/agent-usage/trae-usage'
import { ipcRenderer } from 'electron'
import { subscribeToIpc } from '../subscribe-to-ipc'
import type { ShownCodexResetOffer } from '#shared/agent-accounts/codex/codex-reset-credit-scope'
import type { AccountUsageUpdate } from '../../../shared/agent-usage/rate-limits/rate-limit-usage-updates'
import type {
  AntigravityTargetUsageRead,
  HeldTargetUsageLogins,
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  TargetUsageReadProvider,
  RuntimeTargetUsageRead,
  ShownCodexResetResult
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { UsageReadingsSnapshot } from '../../../shared/agent-usage/rate-limits/usage-readings-types'
import type { PreloadApi } from '../../api-types'

export const rateLimitsApi = {
  get: (): Promise<RateLimitState> => ipcRenderer.invoke('rateLimits:get'),
  getReadings: (hostId?: string): Promise<UsageReadingsSnapshot> =>
    ipcRenderer.invoke('rateLimits:getReadings', hostId),
  refresh: (displayedAccounts?: readonly RuntimeTargetUsageProvider[]): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refresh', displayedAccounts),
  refreshOnOwnerReturn: (): Promise<void> => ipcRenderer.invoke('rateLimits:refreshOnOwnerReturn'),
  refreshCodexForTarget: (target: RateLimitRuntimeTarget): Promise<RateLimitState> =>
    ipcRenderer.invoke('rateLimits:refreshCodexForTarget', target),
  consumeCodexResetCredit: (shown: ShownCodexResetOffer | null): Promise<ShownCodexResetResult> =>
    ipcRenderer.invoke('rateLimits:consumeCodexResetCredit', shown),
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
  readTraeUsage: (): Promise<TraeUsage> => ipcRenderer.invoke('rateLimits:readTraeUsage'),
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
