import {
  getActiveAgentCliPolicy,
  captureAgentCliPolicy
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { nativeTheme, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../worktrees/floating-workspace-directory'
import { sanitizeNetworkSettings } from './network-settings-sanitization'
import { normalizeRexBackendPreference } from './rex-backend-preference'
import { normalizeAppIconId } from '../../../shared/app-lifecycle/identity/app-icon'
import { normalizeUiLanguage } from '../../../shared/i18n/ui-language'
import { normalizeTerminalCustomThemes } from '../../../shared/terminal-themes/terminal-custom-themes'
import { normalizeDesktopTerminalScrollbackRows } from '../../../shared/terminal/replay/terminal-scrollback-policy'
import { normalizeTerminalLineHeight } from '../../../shared/terminal/appearance/terminal-line-height-settings'
import {
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '../../../shared/remote-runtime/pairing/mobile-pairing-custom-address'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '../../../shared/app-lifecycle/computer-awake-mode'
import {
  automaticUpdateSettingsForMode,
  normalizeAutomaticUpdateMode
} from '../../../shared/updater/automatic-update-mode'
import {
  agentCliUpdateSettingsForMode,
  resolveAgentCliUpdateMode
} from '../../../shared/updater/agent-cli-update-mode'
import { resolveAiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import { normalizeGiteaApiBaseUrlSetting } from '../../../shared/source-control/gitea-settings'
import { normalizeDefaultWorktreeHostId } from '../../../shared/execution-host/default-worktree-host'
import { applySettingsUpdateSideEffects } from './settings-update-side-effects'

export async function handleSettingsSet(
  store: Store,
  agentAwakeService: AgentAwakeService | undefined,
  event: { sender: Pick<IpcMainInvokeEvent['sender'], 'id'> },
  args: Partial<GlobalSettings>
): Promise<{
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}> {
  const sanitizedArgs = sanitizeRendererSettingsUpdate(args)
  // Generic settings writers cannot change the server preference owned by Advanced controls.
  delete sanitizedArgs.activeRuntimeEnvironmentId
  // Only the main-process directory picker may grant trusted floating-workspace paths.
  delete sanitizedArgs.floatingTerminalTrustedCwds
  // Only the main-process UNC confirmation dialog may persist trusted UNC hosts.
  delete sanitizedArgs.allowedUncHosts
  // Cooldowns, handled cut identities and floors are written only by the host's account operations.
  delete sanitizedArgs.accountCooldowns
  delete sanitizedArgs.automaticAccountSwitchHandledCuts
  delete sanitizedArgs.automaticAccountSwitchFloors
  delete sanitizedArgs.automaticAccountSwitchHistory
  const changesCli =
    'agentCliUpdateMode' in sanitizedArgs || 'checkAgentCliUpdates' in sanitizedArgs
  const fence = captureAgentCliPolicy()
  const allowCliWrite = () =>
    fence === captureAgentCliPolicy() && getActiveAgentCliPolicy() === 'member'
  const managedError = 'Agent CLI updates are managed by your team'
  let refused = false
  if (changesCli) {
    if (!allowCliWrite()) {
      throw new Error(managedError)
    }
    Object.assign(
      sanitizedArgs,
      agentCliUpdateSettingsForMode(resolveAgentCliUpdateMode(sanitizedArgs))
    )
  }
  if ('automaticUpdateMode' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      automaticUpdateSettingsForMode(
        normalizeAutomaticUpdateMode(
          sanitizedArgs.automaticUpdateMode,
          sanitizedArgs.automaticUpdates
        )
      )
    )
  } else if ('automaticUpdates' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      automaticUpdateSettingsForMode(sanitizedArgs.automaticUpdates ? 'auto' : 'notify')
    )
  }
  if ('computerAwakeMode' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      computerAwakeSettingsForMode(
        normalizeComputerAwakeMode(
          sanitizedArgs.computerAwakeMode,
          sanitizedArgs.keepComputerAwakeWhileAgentsRun
        )
      )
    )
  } else if ('keepComputerAwakeWhileAgentsRun' in sanitizedArgs) {
    Object.assign(
      sanitizedArgs,
      computerAwakeSettingsForMode(sanitizedArgs.keepComputerAwakeWhileAgentsRun ? 'auto' : 'off')
    )
  }
  if (typeof args.floatingTerminalCwd === 'string') {
    sanitizedArgs.floatingTerminalCwd = await sanitizeFloatingWorkspaceDirectorySetting(
      store,
      args.floatingTerminalCwd
    )
  }
  sanitizeNetworkSettings(args, sanitizedArgs)
  normalizeRexBackendPreference(args, sanitizedArgs)
  if ('appIcon' in args) {
    sanitizedArgs.appIcon = normalizeAppIconId(args.appIcon)
  }
  if ('aiVaultSearch' in args) {
    sanitizedArgs.aiVaultSearch = resolveAiVaultSearchSettings(args)
  }
  if ('terminalCustomThemes' in args) {
    sanitizedArgs.terminalCustomThemes = normalizeTerminalCustomThemes(args.terminalCustomThemes)
  }
  if ('terminalScrollbackRows' in args) {
    sanitizedArgs.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      args.terminalScrollbackRows
    )
  }
  if ('terminalLineHeight' in args) {
    sanitizedArgs.terminalLineHeight = normalizeTerminalLineHeight(args.terminalLineHeight)
  }
  if ('uiLanguage' in args) {
    sanitizedArgs.uiLanguage = normalizeUiLanguage(args.uiLanguage)
  }
  if ('giteaApiBaseUrl' in args) {
    sanitizedArgs.giteaApiBaseUrl = normalizeGiteaApiBaseUrlSetting(args.giteaApiBaseUrl)
  }
  if ('defaultWorktreeHostId' in args) {
    sanitizedArgs.defaultWorktreeHostId = normalizeDefaultWorktreeHostId(args.defaultWorktreeHostId)
  }
  if ('mobilePairingCustomAddress' in args) {
    sanitizedArgs.mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
      args.mobilePairingCustomAddress
    )
  }
  if ('mobilePairingCustomAddresses' in args) {
    sanitizedArgs.mobilePairingCustomAddresses = normalizeMobilePairingCustomAddresses(
      args.mobilePairingCustomAddresses
    )
  }
  if (sanitizedArgs.browserPasswordsFillRequiresReauth === false) {
    const { confirmBrowserPasswordOwner } =
      await import('../../browser-passwords/browser-password-reauth')
    if (
      store.getSettings().browserPasswordsFillRequiresReauth !== true ||
      !(await confirmBrowserPasswordOwner('turn off saved password fill authentication', {
        always: true
      }))
    ) {
      delete sanitizedArgs.browserPasswordsFillRequiresReauth
    }
  }
  // No-op UI saves must not inflate settings_changed adoption telemetry.
  const before = store.getSettings()
  const updateOptions = {
    notifyListeners: true,
    ...(changesCli
      ? {
          shouldUpdate: () => {
            refused = !allowCliWrite()
            return !refused
          }
        }
      : {}),
    originWebContentsId: event.sender.id
  }
  const result =
    'agentCliUpdateMode' in sanitizedArgs ||
    'alwaysForceDeleteWorktrees' in sanitizedArgs ||
    'alwaysForceDeletePreservedBranches' in sanitizedArgs
      ? await store.updateSettingsAndFlush(sanitizedArgs, updateOptions)
      : store.updateSettings(sanitizedArgs, updateOptions)
  if (refused) {
    throw new Error(managedError)
  }
  if (args.theme) {
    nativeTheme.themeSource = store.getSettings().theme
  }
  // Enter side effects synchronously after persisting so proxy request barriers activate before yielding.
  await applySettingsUpdateSideEffects({
    store,
    agentAwakeService,
    sanitizedArgs,
    before,
    result
  })
  return { sanitizedArgs, before, result }
}
