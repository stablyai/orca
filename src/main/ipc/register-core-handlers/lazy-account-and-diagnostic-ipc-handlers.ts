import {
  COPILOT_ACCOUNT_CHANNELS,
  CURSOR_ACCOUNT_CHANNELS,
  DEEPSEEK_CREDENTIALS_CHANNELS,
  GROK_ACCOUNT_CHANNELS,
  MINIMAX_CREDENTIALS_CHANNELS,
  OPENCODE_GO_CREDENTIALS_CHANNELS,
  ZCODE_PLAN_CREDENTIALS_CHANNELS
} from '#shared/backend/backend-accounts-ipc-channels'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import type { EndpointProfileSelectionStore } from '../../endpoint-profiles/endpoint-profile-commands'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

export const DIAGNOSTICS_CHANNELS = [
  'diagnostics:getStatus',
  'diagnostics:collectBundle',
  'diagnostics:uploadBundle',
  'diagnostics:openBundlePreview',
  'diagnostics:discardBundlePreview',
  'diagnostics:deleteBundle'
] as const

export const DEVELOPER_PERMISSION_CHANNELS = [
  'developerPermissions:getStatus',
  'developerPermissions:request',
  'developerPermissions:openSettings',
  'developerPermissions:testLocalNetworkConnection'
] as const

export function registerLazyDeveloperPermissionHandlers(): void {
  registerLazyIpcHandleGroup(DEVELOPER_PERMISSION_CHANNELS, async (ipc) => {
    const { registerDeveloperPermissionHandlers } =
      await import('../developer-permissions/developer-permissions')
    registerDeveloperPermissionHandlers(ipc)
  })
}

export const COMPUTER_USE_PERMISSION_CHANNELS = [
  'computerUsePermissions:openSetup',
  'computerUsePermissions:getStatus',
  'computerUsePermissions:reset'
] as const

const ENDPOINT_PROFILES_CHANNELS = [
  'endpointProfiles:getState',
  'endpointProfiles:add',
  'endpointProfiles:update',
  'endpointProfiles:remove',
  'endpointProfiles:select',
  'endpointProfiles:test'
] as const

export function registerLazyAccountAndDiagnosticIpcHandlers(
  rateLimits: RateLimitService,
  store: EndpointProfileSelectionStore
): void {
  registerLazyDiagnosticsHandlers()
  registerLazyDeveloperPermissionHandlers()

  registerLazyComputerUsePermissionHandlers()
  registerLazyIpcHandleGroup(OPENCODE_GO_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerOpenCodeGoCredentialsHandlers } =
      await import('../accounts/opencode-go-credentials')
    registerOpenCodeGoCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(MINIMAX_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerMiniMaxCredentialsHandlers } = await import('../accounts/minimax-credentials')
    registerMiniMaxCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(ZCODE_PLAN_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerZcodePlanCredentialsHandlers } =
      await import('../accounts/zcode-plan-credentials')
    registerZcodePlanCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(DEEPSEEK_CREDENTIALS_CHANNELS, async (ipc) => {
    const { registerDeepSeekCredentialsHandlers } = await import('../accounts/deepseek-credentials')
    registerDeepSeekCredentialsHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(ENDPOINT_PROFILES_CHANNELS, async (ipc) => {
    const { registerEndpointProfilesHandlers } = await import('../accounts/endpoint-profiles')
    registerEndpointProfilesHandlers(store, ipc)
  })

  registerLazyIpcHandleGroup(GROK_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerGrokAccountHandlers } = await import('../accounts/grok-accounts')
    registerGrokAccountHandlers(ipc)
  })

  registerLazyIpcHandleGroup(CURSOR_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCursorAccountHandlers } = await import('../accounts/cursor-accounts')
    registerCursorAccountHandlers(rateLimits, ipc)
  })

  registerLazyIpcHandleGroup(COPILOT_ACCOUNT_CHANNELS, async (ipc) => {
    const { registerCopilotAccountHandlers } = await import('../accounts/copilot-accounts')
    registerCopilotAccountHandlers(ipc)
  })
}

export function registerLazyDiagnosticsHandlers(): void {
  registerLazyIpcHandleGroup(DIAGNOSTICS_CHANNELS, async (ipc) => {
    const { registerDiagnosticsHandlers } = await import('../diagnostics')
    registerDiagnosticsHandlers(ipc)
  })

  registerLazyIpcHandleGroup(['diagnostics:readFrameWindowState'], async (ipc) => {
    const { registerFrameWindowStateHandler } = await import('../frame-window-state')
    registerFrameWindowStateHandler(ipc)
  })
}

export function registerLazyComputerUsePermissionHandlers(): void {
  registerLazyIpcHandleGroup(COMPUTER_USE_PERMISSION_CHANNELS, async (ipc) => {
    const { registerComputerUsePermissionHandlers } = await import('../computer-use-permissions')
    registerComputerUsePermissionHandlers(ipc)
  })
}
