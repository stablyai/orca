import { WorkerPermissionUpdateSchema } from '#shared/settings/agent-worker-honor-agent-permission-schema'
import { allowsPermissionUpdate } from '../../persistence/applying-settings/worker-permission-update'
import {
  writesPermissions,
  type PermissionWriteTicket
} from '../../persistence/loading-store/profile-preferences/worker-permission-commit-state'
import type { AgentHookEditResult } from '../../agent-hooks/installation/agent-hook-settings-transition'
import {
  loadAgentHookEdit,
  pendingAgentHookBirthProof
} from '../../agent-hooks/installation/agent-hook-birth-proof'
import { prepareAgentCliConsent } from '../../agent-cli-update/agent-cli-consent'
import type { IpcMainInvokeEvent } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { AgentAwakeService } from '../../power/agent-awake-service'
import { sanitizeRendererSettingsUpdate } from './renderer-settings-update'
import { sanitizeFloatingWorkspaceDirectorySetting } from '../../workspaces/paths/floating-workspace-directory'
import { sanitizeNetworkSettings } from './network-settings-sanitization'
import { normalizeAppIconId } from '#shared/app-lifecycle/identity/app-icon'
import { normalizeUiLanguage } from '#shared/i18n/ui-language'
import { normalizeTerminalCustomThemes } from '#shared/terminal-themes/terminal-custom-themes'
import { normalizeDesktopTerminalScrollbackRows } from '#shared/terminal/replay/terminal-scrollback-policy'
import { normalizeTerminalLineHeight } from '#shared/terminal/appearance/terminal-line-height-settings'
import {
  normalizeMobilePairingCustomAddress,
  normalizeMobilePairingCustomAddresses
} from '#shared/remote-runtime/pairing/mobile-pairing-custom-address'
import {
  computerAwakeSettingsForMode,
  normalizeComputerAwakeMode
} from '#shared/app-lifecycle/computer-awake-mode'
import {
  automaticUpdateSettingsForMode,
  normalizeAutomaticUpdateMode
} from '#shared/updater/automatic-update-mode'
import { resolveAiVaultSearchSettings } from '#shared/ai-vault/search/ai-vault-search-settings'
import { normalizeGiteaApiBaseUrlSetting } from '#shared/source-control/gitea-settings'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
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
  hostEffects?: SettingsSetHostEffects,
  preAcquiredTicket?: PermissionWriteTicket
): Promise<{
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
  hookResult?: AgentHookEditResult
}> {
  const ticket =
    preAcquiredTicket ?? store.workerPermissions?.beginUpdate(args, store.getSettings())
  try {
    if (ticket?.ready) {
      await ticket.ready
    }
    const sanitizedArgs = sanitizeRendererSettingsUpdate(args)
    if ('agentWorkerHonorAgentPermission' in sanitizedArgs) {
      sanitizedArgs.agentWorkerHonorAgentPermission = WorkerPermissionUpdateSchema.parse(
        sanitizedArgs.agentWorkerHonorAgentPermission
      )
    }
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
      sanitizedArgs.defaultWorktreeHostId = normalizeDefaultWorktreeHostId(
        args.defaultWorktreeHostId
      )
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
    if (
      sanitizedArgs.browserPasswordsFillRequiresReauth === false &&
      (store.getSettings().browserPasswordsFillRequiresReauth !== true ||
        !(await hostEffects?.confirmDisablePasswordReauth?.()))
    ) {
      delete sanitizedArgs.browserPasswordsFillRequiresReauth
    }
    // No-op UI saves must not inflate settings_changed adoption telemetry.
    const proof =
      typeof sanitizedArgs.agentStatusHooksEnabled === 'boolean'
        ? pendingAgentHookBirthProof()
        : null
    const pending = loadAgentHookEdit(store, sanitizedArgs, proof)
    const hooks = pending ? (await pending)?.prepareAgentHookEdit(store, sanitizedArgs) : undefined
    const initial = store.getSettings()
    let refused = false
    const updateOptions = {
      canApply: (current: GlobalSettings, updates: Partial<GlobalSettings>) => {
        refused = !allowsPermissionUpdate(
          current,
          store.workerPermissions?.committed,
          updates,
          true
        )
        return !refused
      },
      deriveUpdates: hooks?.deriveUpdates,
      notifyListeners: true,
      originWebContentsId: event.sender.id
    }
    const enablingRailAndInbox =
      sanitizedArgs.experimentalAppRail === true &&
      sanitizedArgs.experimentalActivityCenter === true
    let result: GlobalSettings
    if (saveConsent) {
      result = await saveConsent(event.sender.id, hooks?.deriveUpdates, updateOptions.canApply)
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
      writesPermissions(sanitizedArgs) ||
      'alwaysForceDeleteWorktrees' in sanitizedArgs ||
      'alwaysForceDeletePreservedBranches' in sanitizedArgs
    ) {
      result = await store.updateSettingsAndFlush(sanitizedArgs, updateOptions)
    } else {
      store.updateSettings(sanitizedArgs, updateOptions)
      result = store.getSettings()
    }
    if (refused) {
      throw new Error('Change agent permissions from Agent Settings.')
    }
    ticket?.release()
    const saved = hooks?.finish(result)
    const before = saved?.before ?? initial
    trackAgentHookMasterSettingUpdate(before, result, sanitizedArgs, 'desktop')
    if (args.theme) {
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
  } finally {
    ticket?.release()
  }
}
