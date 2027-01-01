import type { AgentHookEditResult } from '../../agent-hooks/installation/agent-hook-settings-transition'
import {
  loadAgentHookEdit,
  pendingAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { prepareAgentCliConsent } from '../../agent-cli-update/agent-cli-consent'
import type { IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'
import { acceptWorkspaceDirectory } from '../../persistence/applying-settings/workspace-directory-installation'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../../workspaces/paths/floating-workspace-directory'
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
import { trackAgentHookMasterSettingUpdate } from '../../telemetry/agent-hook-controls-telemetry'

export type SettingsSetHostEffects = {
  confirmDisablePasswordReauth?: () => Promise<boolean>
  onThemeChanged?: (theme: GlobalSettings['theme']) => void
  applySideEffects?: (args: {
    store: Store
    managedHooksDispatched?: boolean
    heldProof?: Promise<void> | null
    sanitizedArgs: Partial<GlobalSettings>
    before: GlobalSettings
    result: GlobalSettings
  }) => Promise<void> | void
}

export async function handleSettingsSet(
  store: Store,
  _agentAwakeService: AgentAwakeService | undefined,
  event: { sender: Pick<IpcMainInvokeEvent['sender'], 'id'> },
  args: Partial<GlobalSettings>,
  pendingRailSaves?: Set<Promise<GlobalSettings>>,
  hostEffects?: SettingsSetHostEffects
): Promise<{
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
  hookResult?: AgentHookEditResult
}> {
  const sanitizedArgs = sanitizeRendererSettingsUpdate(args, store.getSettings())
  if (
    sanitizedArgs.workspaceDir !== undefined &&
    !(await acceptWorkspaceDirectory(sanitizedArgs.workspaceDir, store.getSettings().workspaceDir))
  ) {
    delete sanitizedArgs.workspaceDir
  }
  const changesCli =
    'agentCliUpdateMode' in sanitizedArgs || 'checkAgentCliUpdates' in sanitizedArgs
  // A rejected durable mutation freezes later saves. Reject malformed IPC input before it starts.
  const policy = sanitizedArgs.workspaceLineagePolicy
  if (policy !== undefined && policy !== 'any-project' && policy !== 'same-project') {
    throw new Error('Invalid workspace lineage policy.')
  }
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
  if (typeof sanitizedArgs.floatingTerminalCwd === 'string') {
    sanitizedArgs.floatingTerminalCwd = await sanitizeFloatingWorkspaceDirectorySetting(
      store,
      sanitizedArgs.floatingTerminalCwd
    )
  }
  sanitizeNetworkSettings(sanitizedArgs, sanitizedArgs)
  if ('appIcon' in sanitizedArgs) {
    sanitizedArgs.appIcon = normalizeAppIconId(sanitizedArgs.appIcon)
  }
  if ('aiVaultSearch' in sanitizedArgs) {
    sanitizedArgs.aiVaultSearch = resolveAiVaultSearchSettings(sanitizedArgs)
  }
  if ('terminalCustomThemes' in sanitizedArgs) {
    sanitizedArgs.terminalCustomThemes = normalizeTerminalCustomThemes(
      sanitizedArgs.terminalCustomThemes
    )
  }
  if ('terminalScrollbackRows' in sanitizedArgs) {
    sanitizedArgs.terminalScrollbackRows = normalizeDesktopTerminalScrollbackRows(
      sanitizedArgs.terminalScrollbackRows
    )
  }
  if ('terminalLineHeight' in sanitizedArgs) {
    sanitizedArgs.terminalLineHeight = normalizeTerminalLineHeight(sanitizedArgs.terminalLineHeight)
  }
  if ('uiLanguage' in sanitizedArgs) {
    sanitizedArgs.uiLanguage = normalizeUiLanguage(sanitizedArgs.uiLanguage)
  }
  if ('giteaApiBaseUrl' in sanitizedArgs) {
    sanitizedArgs.giteaApiBaseUrl = normalizeGiteaApiBaseUrlSetting(sanitizedArgs.giteaApiBaseUrl)
  }
  if ('defaultWorktreeHostId' in sanitizedArgs) {
    sanitizedArgs.defaultWorktreeHostId = normalizeDefaultWorktreeHostId(
      sanitizedArgs.defaultWorktreeHostId
    )
  }
  if ('mobilePairingCustomAddress' in sanitizedArgs) {
    sanitizedArgs.mobilePairingCustomAddress = normalizeMobilePairingCustomAddress(
      sanitizedArgs.mobilePairingCustomAddress
    )
  }
  if ('mobilePairingCustomAddresses' in sanitizedArgs) {
    sanitizedArgs.mobilePairingCustomAddresses = normalizeMobilePairingCustomAddresses(
      sanitizedArgs.mobilePairingCustomAddresses
    )
  }
  if (
    sanitizedArgs.browserPasswordsFillRequiresReauth === false &&
    (store.getSettings().browserPasswordsFillRequiresReauth !== true ||
      !(await hostEffects?.confirmDisablePasswordReauth?.()))
  ) {
    delete sanitizedArgs.browserPasswordsFillRequiresReauth
  }
  // No-op UI saves must not inflate settings_changed adoption telemetry.
  const proof =
    typeof sanitizedArgs.agentStatusHooksEnabled === 'boolean' ? pendingAgentHookBirthProof() : null
  const pending = loadAgentHookEdit(store, sanitizedArgs, proof)
  const hooks = pending ? (await pending)?.prepareAgentHookEdit(store, sanitizedArgs) : undefined
  const initial = store.getSettings()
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
              (edited.has(key) || !Object.is(value, Reflect.get(initial, key)))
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
    'workspaceLineagePolicy' in sanitizedArgs ||
    'alwaysForceDeleteWorktrees' in sanitizedArgs ||
    'alwaysForceDeletePreservedBranches' in sanitizedArgs
  ) {
    result = await store.updateSettingsAndFlush(sanitizedArgs, updateOptions)
  } else {
    result = store.updateSettings(sanitizedArgs, updateOptions)
  }
  const saved = hooks?.finish(result)
  const before = saved?.before ?? initial
  trackAgentHookMasterSettingUpdate(before, result, sanitizedArgs, 'desktop')
  if (sanitizedArgs.theme) {
    hostEffects?.onThemeChanged?.(store.getSettings().theme)
  }
  // Enter side effects synchronously after persisting so proxy request barriers activate before yielding.
  await hostEffects?.applySideEffects?.({
    store,
    sanitizedArgs,
    managedHooksDispatched: !!saved,
    heldProof: proof,
    before,
    result
  })
  return { sanitizedArgs, before, result, ...(saved && { hookResult: saved.hookResult }) }
}
