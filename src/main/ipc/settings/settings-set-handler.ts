import type { AgentHookEditResult } from '../../agent-hooks/installation/agent-hook-settings-transition'
import {
  editsAgentHooks,
  pendingAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { prepareAgentCliConsent } from '../../agent-cli-update/agent-cli-consent'
import { nativeTheme, type IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../worktrees/floating-workspace-directory'
import { sanitizeNetworkSettings } from './network-settings-sanitization'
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
import { resolveAiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import { normalizeGiteaApiBaseUrlSetting } from '../../../shared/source-control/gitea-settings'
import { normalizeDefaultWorktreeHostId } from '../../../shared/execution-host/default-worktree-host'
import { applySettingsUpdateSideEffects } from './settings-update-side-effects'

export async function handleSettingsSet(
  store: Store,
  _agentAwakeService: AgentAwakeService | undefined,
  event: { sender: Pick<IpcMainInvokeEvent['sender'], 'id'> },
  args: Partial<GlobalSettings>,
  pendingRailSaves?: Set<Promise<GlobalSettings>>
): Promise<{
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
  hookResult?: AgentHookEditResult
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
  delete sanitizedArgs.accountFallbackCooldowns
  delete sanitizedArgs.automaticAccountSwitchHandledCuts
  delete sanitizedArgs.automaticAccountSwitchFloors
  delete sanitizedArgs.automaticAccountSwitchHistory
  const changesCli =
    'agentCliUpdateMode' in sanitizedArgs || 'checkAgentCliUpdates' in sanitizedArgs
  const saveConsent = changesCli ? prepareAgentCliConsent(store, sanitizedArgs) : undefined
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
  const hookEdit = editsAgentHooks(sanitizedArgs)
  const proof =
    typeof sanitizedArgs.agentStatusHooksEnabled === 'boolean' ? pendingAgentHookBirthProof() : null
  if (proof) {
    await proof
  }
  let before = store.getSettings()
  const hooks =
    hookEdit && before.agentHookAdmission?.version === 3
      ? (
          await import('../../agent-hooks/installation/agent-hook-settings-transition')
        ).prepareAgentHookEdit(store, sanitizedArgs)
      : undefined
  const updateOptions = {
    deriveUpdates: hooks?.deriveUpdates,
    notifyListeners: true,
    originWebContentsId: event.sender.id
  }
  const enablingRailAndInbox =
    sanitizedArgs.experimentalAppRail === true && sanitizedArgs.experimentalActivityCenter === true
  let result: GlobalSettings
  if (saveConsent) {
    result = await saveConsent(event.sender.id, hooks?.deriveUpdates)
  } else if (enablingRailAndInbox) {
    // A native menu edit can land while this write waits for an earlier profile save.
    const edited = new Set<string>()
    const unsubscribe = store.onSettingsChanged((updates) => {
      for (const key of Object.keys(updates)) {
        edited.add(key)
      }
    })
    let superseded = false
    try {
      const save = store.updateSettingsAndFlush(sanitizedArgs, {
        ...updateOptions,
        shouldUpdate: (current) => {
          superseded = Object.entries(sanitizedArgs).some(([key, requested]) => {
            const value = Reflect.get(current, key)
            return (
              !Object.is(value, requested) &&
              (edited.has(key) || !Object.is(value, Reflect.get(before, key)))
            )
          })
          return !superseded
        }
      })
      pendingRailSaves?.add(save)
      try {
        result = await save
      } finally {
        pendingRailSaves?.delete(save)
      }
    } finally {
      unsubscribe()
    }
    if (superseded) {
      throw new Error('App rail preferences changed while saving')
    }
  } else if (
    hooks ||
    'alwaysForceDeleteWorktrees' in sanitizedArgs ||
    'alwaysForceDeletePreservedBranches' in sanitizedArgs
  ) {
    result = await store.updateSettingsAndFlush(sanitizedArgs, updateOptions)
  } else {
    result = store.updateSettings(sanitizedArgs, updateOptions)
  }
  const saved = hooks ? await hooks.finish(result) : undefined
  if (saved) {
    before = saved.before
  }
  if (args.theme) {
    nativeTheme.themeSource = store.getSettings().theme
  }
  // Enter side effects synchronously after persisting so proxy request barriers activate before yielding.
  await applySettingsUpdateSideEffects({
    store,
    sanitizedArgs,
    heldProof: proof,
    before,
    result,
    originWebContentsId: event.sender.id
  })
  return { sanitizedArgs, before, result, ...(saved && { hookResult: saved.hookResult }) }
}
