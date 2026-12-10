import { allowBackgroundProviderProbes } from '../../shared/privacy/privacy-policy'
import { getWslHostService } from '../wsl/host-lifecycle/wsl-host-service-instance'
import { resolveWslDefaultDistro } from '../wsl/discovery/wsl-default-distro'
import { callRuntimeEnvironment } from './runtime-environments/requests/runtime-environment-transport-routing'
import { app, ipcMain } from 'electron'
import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import type {
  RateLimitRuntimeTarget,
  RuntimeTargetUsageProvider,
  UseClaudeResetGrantRequest
} from '../../shared/agent-usage/rate-limits/rate-limit-types'
import { UseClaudeResetGrantParams } from '../../shared/rpc-contract/accounts/accounts-params'
import type { CodexAccountService } from '../codex-accounts/service'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { getSelectedClaudeAccountIdForTarget } from '../claude-accounts/selection/runtime-selection'
import { getSelectedCodexAccountIdForTarget } from '../codex-accounts/account-management/runtime-selection'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

async function targetAllowsProviderProbes(target: RateLimitRuntimeTarget): Promise<boolean> {
  const service = getWslHostService()
  if (target.runtime !== 'wsl' || !service?.getStatuses().length) {
    return true
  }
  const distro = target.wslDistro?.trim() || (await resolveWslDefaultDistro())
  if (typeof distro !== 'string') {
    return false
  }
  const host = service
    .getStatuses()
    .find((status) => status.distro.toLowerCase() === distro.toLowerCase())
  if (!host) {
    return true
  }
  if (host.state !== 'ready' && host.state !== 'idle') {
    return false
  }
  const reply = await callRuntimeEnvironment(
    app.getPath('userData'),
    host.environmentId,
    'settings.get',
    undefined,
    5_000,
    undefined,
    undefined,
    { observeOnly: true, background: true }
  ).catch(() => null)
  if (
    !reply?.ok ||
    !reply.result ||
    typeof reply.result !== 'object' ||
    !('settings' in reply.result)
  ) {
    return false
  }
  const settings = reply.result.settings
  return (
    !!settings &&
    typeof settings === 'object' &&
    allowBackgroundProviderProbes({
      privacyModeEnabled: 'privacyModeEnabled' in settings && settings.privacyModeEnabled === true
    })
  )
}

export function registerRateLimitHandlers(
  rateLimits: RateLimitService,
  codexAccounts: CodexAccountService,
  getSettings: () => GlobalSettings,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  ipc.handle('rateLimits:get', () => rateLimits.getState())
  ipc.handle('rateLimits:getReadings', (_event, hostId?: string) =>
    rateLimits.getUsageReadings(typeof hostId === 'string' ? hostId : undefined)
  )
  ipc.handle('rateLimits:refresh', (_event, displayedAccounts?: RuntimeTargetUsageProvider[]) =>
    rateLimits.refresh(Array.isArray(displayedAccounts) ? displayedAccounts : [], {
      explicit: true
    })
  )
  ipc.handle('rateLimits:refreshOnOwnerReturn', () => rateLimits.refreshOnOwnerReturn())
  ipc.handle(
    'rateLimits:refreshCodexForTarget',
    (_event, target: RateLimitRuntimeTarget, explicit?: boolean) =>
      rateLimits.refreshCodexForTarget(target, explicit === true)
  )
  // Why: managed desktop resets must share the mobile mutation queue and durable ledger.
  ipc.handle('rateLimits:consumeCodexResetCredit', () =>
    codexAccounts.consumeCurrentRateLimitResetCredit()
  )
  ipc.handle('rateLimits:useClaudeResetGrant', (_event, rawRequest: UseClaudeResetGrantRequest) =>
    rateLimits.useClaudeResetGrant(UseClaudeResetGrantParams.parse(rawRequest))
  )
  ipc.handle(
    'rateLimits:refreshClaudeForTarget',
    (_event, target: RateLimitRuntimeTarget, explicit?: boolean) =>
      rateLimits.refreshClaudeForTarget(target, explicit === true)
  )
  ipc.handle(
    'rateLimits:fetchInactiveClaudeAccounts',
    (_event, nativeChatPreview?: boolean, force?: boolean) =>
      rateLimits.fetchInactiveClaudeAccountsOnOpen(nativeChatPreview === true, force === true)
  )
  ipc.handle('rateLimits:fetchInactiveCodexAccounts', (_event, force?: boolean) =>
    rateLimits.fetchInactiveCodexAccountsOnOpen(force === true)
  )
  ipc.handle('rateLimits:refreshGrok', () => rateLimits.refreshGrok())
  ipc.handle('rateLimits:refreshKimi', () => rateLimits.refreshKimi())
  ipc.handle('rateLimits:refreshCursor', () => rateLimits.refreshCursor())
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
    async (
      _event,
      target: RateLimitRuntimeTarget,
      providers: RuntimeTargetUsageProvider[],
      explicit?: boolean
    ) => {
      if (explicit !== true && !(await targetAllowsProviderProbes(target))) {
        return {}
      }
      return rateLimits.readUsageForRuntimeTarget(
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
    }
  )
  // Isolated from Claude/Codex so slow WSL agy probes never delay fast OAuth/account reads.
  ipc.handle(
    'rateLimits:readAntigravityUsageForTarget',
    async (_event, target: RateLimitRuntimeTarget, explicit?: boolean) =>
      explicit === true || (await targetAllowsProviderProbes(target))
        ? rateLimits.readAntigravityUsageForTarget(target, explicit === true)
        : { reading: null, accounts: [] }
  )
}
