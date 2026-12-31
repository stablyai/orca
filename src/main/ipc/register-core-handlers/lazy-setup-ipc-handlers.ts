import {
  createStoreNativeSettingsProjection,
  type NativeSettingsProjection
} from '../../core-desktop/native-settings-projection'
import { ipcMain } from 'electron'
import { CODEX_CONFIG_SYNC_IPC_CHANNELS } from '#shared/backend/backend-accounts-ipc-channels'
import { PREFLIGHT_IPC_CHANNELS } from '../../../shared/backend/backend-local-tools-ipc-channels'
import type { CodexAccountService } from '../../codex-accounts/service'
import type { KeybindingService } from '../../keybindings/keybinding-service'
import type { Store } from '../../persistence/loading-store/store'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import type { ShellCorePort } from '../shell/shell-core-port'

export const CLI_IPC_CHANNELS = [
  'cli:getInstallStatus',
  'cli:install',
  'cli:remove',
  'cli:getWslInstallStatus',
  'cli:installWsl',
  'cli:removeWsl'
] as const

export { PREFLIGHT_IPC_CHANNELS }

const ONBOARDING_IPC_CHANNELS = [
  'onboarding:get',
  'onboarding:update',
  'onboarding:getChatUiLaunchTipVariant'
] as const

export { CODEX_CONFIG_SYNC_IPC_CHANNELS }

const LOCALHOST_WORKTREE_LABELS_IPC_CHANNELS = ['localhostWorktreeLabels:register'] as const

export const SHELL_IPC_CHANNELS = [
  'shell:openPath',
  'shell:openInFileManager',
  'shell:openInExternalEditor',
  'shell:openForwardedUrl',
  'shell:openUrl',
  'shell:openMailto',
  'shell:openFilePath',
  'shell:openFileUri',
  'shell:openRemoteMappedLocalPath',
  'shell:pathsExist',
  'shell:pathExists',
  'shell:confirmUncHostAccess',
  'shell:pickDirectory',
  'shell:pickAttachment',
  'shell:pickAttachments',
  'shell:pickImage',
  'shell:pickRepoIconImage',
  'shell:pickAudio'
] as const

export const DASHBOARD_POPOUT_IPC_CHANNELS = [
  'dashboardPopout:open',
  'dashboard:publishSnapshot',
  'dashboard:requestSnapshot',
  'dashboard:getPopoutOpen',
  'dashboardPopout:revealAgent',
  'dashboardPopout:ackAgent'
] as const

export const OAUTH_LOOPBACK_IPC_CHANNELS = [
  'oauthLoopback:open',
  'oauthLoopback:arm',
  'oauthLoopback:wait',
  'oauthLoopback:finish',
  'oauthLoopback:cancel'
] as const

export function registerLazyCliHandlers(): void {
  registerLazyIpcHandleGroup(CLI_IPC_CHANNELS, async (ipc) => {
    const { registerCliHandlers } = await import('../cli')
    registerCliHandlers(ipc)
  })
}

export function registerLazyShellHandlers(
  core: ShellCorePort | (() => Promise<ShellCorePort>)
): () => void {
  for (const channel of SHELL_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  registerLazyIpcHandleGroup(SHELL_IPC_CHANNELS, async (ipc) => {
    const [{ registerShellHandlers }, resolvedCore] = await Promise.all([
      import('../shell/shell'),
      typeof core === 'function' ? core() : core
    ])
    registerShellHandlers(resolvedCore, undefined, ipc)
  })
  return () => {
    for (const channel of SHELL_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
}

export function registerLazySetupIpcHandlers(
  store: Store,
  codexAccounts: CodexAccountService,
  keybindings?: KeybindingService
): void {
  registerLazyCliHandlers()
  registerLazyIpcHandleGroup(PREFLIGHT_IPC_CHANNELS, async (ipc) => {
    const { registerPreflightHandlers } = await import('../preflight/preflight')
    registerPreflightHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(ONBOARDING_IPC_CHANNELS, async (ipc) => {
    const { registerOnboardingHandlers } = await import('../onboarding')
    registerOnboardingHandlers(store, ipc)
  })
  registerLazyIpcHandleGroup(CODEX_CONFIG_SYNC_IPC_CHANNELS, async (ipc) => {
    const { registerCodexConfigSyncHandlers } = await import('../accounts/codex-config-sync')
    registerCodexConfigSyncHandlers(codexAccounts.runtimeHomeService, ipc)
  })
  registerLazyIpcHandleGroup(LOCALHOST_WORKTREE_LABELS_IPC_CHANNELS, async (ipc) => {
    const { registerLocalhostWorktreeLabelHandlers } =
      await import('../ports/localhost-worktree-labels')
    registerLocalhostWorktreeLabelHandlers(store, ipc)
  })
  registerLazyShellHandlers(async () => {
    const { createStoreShellCorePort } = await import('../shell/shell-core-port')
    return createStoreShellCorePort(store)
  })
  registerLazyOauthLoopbackHandlers()
  registerLazyDashboardHandlers(createStoreNativeSettingsProjection(store), () => keybindings)
}

export function registerLazyOauthLoopbackHandlers(): void {
  // Capture renderer lifetime before the lazy import so a reload during first load cannot leak a listener.
  ipcMain.handle('oauthLoopback:open', async (event, raw: unknown) => {
    if (event.sender.isDestroyed()) {
      return null
    }
    const lifetime = abortWhenRendererGone(event.sender)
    try {
      const { handleOauthLoopbackOpen } = await import('../oauth-loopback-relay')
      return await handleOauthLoopbackOpen(event, raw, lifetime)
    } catch (error) {
      lifetime.dispose()
      throw error
    }
  })
  registerLazyIpcHandleGroup(
    OAUTH_LOOPBACK_IPC_CHANNELS.filter((channel) => channel !== 'oauthLoopback:open'),
    async (ipc) => {
      const { registerOauthLoopbackHandlers } = await import('../oauth-loopback-relay')
      registerOauthLoopbackHandlers(ipc)
    }
  )
}

export function registerLazyDashboardHandlers(
  nativeSettings: NativeSettingsProjection,
  keybindings: () => KeybindingService | undefined
): void {
  registerLazyIpcHandleGroup(DASHBOARD_POPOUT_IPC_CHANNELS, async (ipc) => {
    const { registerDashboardPopoutHandlers } = await import('../dashboard/dashboard-popout')
    registerDashboardPopoutHandlers(nativeSettings, keybindings, ipc)
  })
}
