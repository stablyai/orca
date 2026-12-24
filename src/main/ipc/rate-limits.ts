import { ipcMain } from 'electron'
import { isTuiAgentEnabled } from '../../shared/agent-launch/catalog/tui-agent-selection'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type {
  RateLimitRuntimeTarget,
  RateLimitState,
  RuntimeTargetUsageProvider,
  TargetUsageReadProvider,
  UseClaudeResetGrantRequest
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { UseClaudeResetGrantParams } from '../../shared/rpc-contract/accounts/accounts-params'
import type { CodexAccountService } from '../codex-accounts/service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getSelectedClaudeAccountIdForTarget } from '../claude-accounts/selection/runtime-selection'
import { getSelectedCodexAccountIdForTarget } from '../codex-accounts/account-management/runtime-selection'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import { withCodexUsageRetry } from '../rate-limits/providers/codex/codex-usage-refresh-retry'

export async function refreshDesktopUsage(
  rateLimits: RateLimitService,
  displayedAccounts: readonly RuntimeTargetUsageProvider[]
): Promise<RateLimitState> {
  const state = await withCodexUsageRetry(() => rateLimits.refresh(displayedAccounts))
  // Displayed provider rows can have closed submenus. Claude and Codex read saved accounts on open.
  if (
    state.inactiveAntigravityReads?.length ||
    state.antigravityAccounts?.some((account) => !account.active)
  ) {
    void rateLimits.fetchInactiveAntigravityAccountsOnOpen().catch(() => {})
  }
  return state
}

export function registerRateLimitHandlers(
  rateLimits: RateLimitService,
  codexAccounts: CodexAccountService,
  getSettings: () => GlobalSettings,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('rateLimits:getNcaUsage', async () => {
    if (
      process.platform !== 'darwin' ||
      !isTuiAgentEnabled('nca', getSettings().disabledTuiAgents)
    ) {
      return { status: 'unavailable', updatedAt: Date.now(), amounts: [] }
    }
    const { readNcaAccountUsage } = await import('../nca/nca-account-usage')
    return readNcaAccountUsage()
  })
  ipc.handle('rateLimits:get', () => rateLimits.getState())
  ipc.handle('rateLimits:getReadings', (_event, hostId?: string) =>
    rateLimits.getUsageReadings(typeof hostId === 'string' ? hostId : undefined)
  )
  ipc.handle('rateLimits:refresh', (_event, displayedAccounts?: RuntimeTargetUsageProvider[]) =>
    refreshDesktopUsage(rateLimits, Array.isArray(displayedAccounts) ? displayedAccounts : [])
  )
  ipc.handle('rateLimits:refreshOnOwnerReturn', () => rateLimits.refreshOnOwnerReturn())
  ipc.handle('rateLimits:refreshCodexForTarget', (_event, target: RateLimitRuntimeTarget) =>
    rateLimits.refreshCodexForUser(target)
  )
  // Why: managed desktop resets must share the mobile mutation queue and durable ledger.
  ipc.handle('rateLimits:consumeCodexResetCredit', () =>
    codexAccounts.consumeCurrentRateLimitResetCredit()
  )
  ipc.handle('rateLimits:useClaudeResetGrant', (_event, rawRequest: UseClaudeResetGrantRequest) =>
    rateLimits.useClaudeResetGrant(UseClaudeResetGrantParams.parse(rawRequest))
  )
  ipc.handle('rateLimits:refreshClaudeForTarget', (_event, target: RateLimitRuntimeTarget) =>
    rateLimits.refreshClaudeForTarget(target, true)
  )
  ipc.handle(
    'rateLimits:fetchInactiveClaudeAccounts',
    (_event, nativeChatPreview?: boolean, force?: boolean) =>
      rateLimits.fetchInactiveClaudeAccountsOnOpen(nativeChatPreview === true, force === true)
  )
  ipc.handle('rateLimits:fetchInactiveCodexAccounts', (_event, force?: boolean) =>
    rateLimits.fetchInactiveCodexAccountsOnOpen(force === true)
  )
  ipc.handle('rateLimits:fetchInactiveAntigravityAccounts', (_event, force?: boolean) =>
    rateLimits.fetchInactiveAntigravityAccountsOnOpen(force === true)
  )
  ipc.handle('rateLimits:refreshGrok', () => rateLimits.refreshGrok())
  ipc.handle('rateLimits:refreshKimi', () => rateLimits.refreshKimi())
  ipc.handle('rateLimits:refreshCursor', () =>
    rateLimits.refreshCursor({ desktopPrompt: process.platform === 'darwin' })
  )
  ipc.handle('rateLimits:refreshCopilot', () => rateLimits.refreshCopilot())
  ipc.handle('rateLimits:refreshOpenCodeGo', () => rateLimits.refreshOpenCodeGo())
  ipc.handle('rateLimits:refreshZcode', () => rateLimits.refreshZcode())
  ipc.handle('rateLimits:refreshDeepSeek', () => rateLimits.refreshDeepSeek())
  ipc.handle('rateLimits:refreshAntigravity', () =>
    rateLimits.refreshAntigravity({ allowDisabled: false })
  )
  // Why: a focused WSL host's distro usage is read without switching the desktop's own target.
  ipc.handle(
    'rateLimits:readUsageForRuntimeTarget',
    (
      _event,
      target: RateLimitRuntimeTarget,
      providers: TargetUsageReadProvider[],
      explicit?: boolean
    ) =>
      rateLimits.readUsageForRuntimeTarget(
        target,
        providers,
        () => {
          const settings = getSettings()
          return {
            claude: getSelectedClaudeAccountIdForTarget(settings, target),
            codex: getSelectedCodexAccountIdForTarget(settings, target)
          }
        },
        explicit === true
      )
  )
  // Isolated from Claude/Codex so slow WSL agy probes never delay fast OAuth/account reads.
  ipc.handle(
    'rateLimits:readAntigravityUsageForTarget',
    (_event, target: RateLimitRuntimeTarget, explicit?: boolean) =>
      rateLimits.readAntigravityUsageForTarget(target, explicit === true)
  )
}
