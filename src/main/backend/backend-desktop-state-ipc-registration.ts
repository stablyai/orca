import {
  isAgentStatusHooksEnabledForAgent,
  needsFullHookReconcile
} from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  BACKEND_UI_JIRA_FILTER_IPC_CHANNELS
} from '../../shared/backend/backend-desktop-state-ipc-channels'
import type { BackendCoreIpcHostSendChannel } from '../../shared/backend/backend-runtime-contract'
import { persistedUIValuesEqual } from '../../shared/collections/persisted-ui-equality'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { isHookStartupQuitting } from '../agent-hooks/installation/agent-hook-birth-proof'
import { hermesLaunchNeedsPlugin } from '../hermes/hermes-arguments-profile'
import { setMainUiLanguage } from '../i18n/main-i18n'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerOnboardingHandlers } from '../ipc/onboarding'
import { registerSessionHandlers } from '../ipc/session'
import type { SessionSenderResolver } from '../ipc/session-write-trace'
import {
  deliverAgentHookSettingsEditNotice,
  registerSharedAgentHookSettingsHandlers,
  registerSharedSettingsHandlers,
  settingsChangedPayload
} from '../ipc/settings/shared-settings-handlers'
import {
  refreshWorktreeRootsAfterUpdate,
  trackChangedSettings,
  trackDashboardAndAccountSwitchingUpdate
} from '../ipc/settings/shared-settings-side-effects'
import { applyMainWindowUIUpdate, registerSharedUiHandlers } from '../ipc/shared-ui-handlers'
import type { Store } from '../persistence/loading-store/store'
import {
  onCommittedStoreTrustedOrcaHooks,
  withCommittedStoreTrustedOrcaHooks
} from '../runtime/client/mutate-trusted-orca-hooks'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerBackendSettingsFileIpc } from './backend-settings-file-ipc'
import { ensureChatUiLaunchTipCohort } from '../telemetry/chat-ui-launch-tip-cohort'
import { registerLazyBackendIpcGroup, resolveBackendSenderWindow } from './backend-core-ipc-host'

export type RegisterBackendDesktopStateIpcOptions = {
  registrar: AgentHookIpcRegistrar
  userDataPath: string
  runtime: OrcaRuntimeService
  store: Store
  hasLiveDesktopRenderer: () => boolean
  hostSend: (
    senderId: number | null,
    channel: BackendCoreIpcHostSendChannel,
    args: unknown[]
  ) => Promise<void> | void
}

const resolveBackendSessionSender: SessionSenderResolver = (event) => {
  const win = event?.sender ? resolveBackendSenderWindow(event.sender) : null
  return win
    ? {
        windowKey: win.windowKey,
        windowKind: win.kind,
        ...(typeof event.sender.id === 'number' ? { webContentsId: event.sender.id } : {})
      }
    : null
}

async function applyBackendSettingsSideEffects(args: {
  store: Store
  managedHooksDispatched?: boolean
  sanitizedArgs: Partial<GlobalSettings>
  before: GlobalSettings
  result: GlobalSettings
}): Promise<void> {
  const { store, sanitizedArgs, before, result } = args
  trackDashboardAndAccountSwitchingUpdate(args)
  const hookChanged = needsFullHookReconcile(before, result, sanitizedArgs)
  const hermesOnly = !hookChanged && hermesLaunchNeedsPlugin(before, result)
  const admitted = result.agentHookAdmission?.version === 3
  if (
    hookChanged ||
    'claudeSubagentNavigationEnabled' in sanitizedArgs ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      result.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  ) {
    const { getClaudeAgentViewService } = await import('../claude/agent-view/agent-view-service')
    const view = getClaudeAgentViewService().reconcile(admitted ? store.getSettings() : result)
    if (!args.managedHooksDispatched) {
      await view
    }
  }
  if (!args.managedHooksDispatched && (hookChanged || hermesOnly)) {
    const [
      { applyAgentStatusHooksEnabled, clearAgentHookRemovalPending },
      { recordManagedHookInstallFailure }
    ] = await Promise.all([
      import('../agent-hooks/installation/managed-agent-hook-controls'),
      import('../agent-hooks/installation/install-telemetry')
    ])
    await applyAgentStatusHooksEnabled(result.agentStatusHooksEnabled, result, {
      agents: hermesOnly ? ['hermes'] : undefined,
      userInitiated: true,
      shouldHydrateShellPath: getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (agent) =>
        (!admitted || !isHookStartupQuitting(store)) &&
        isAgentStatusHooksEnabledForAgent(store.getSettings(), agent),
      shouldContinueRemoval: (agent) =>
        !isAgentStatusHooksEnabledForAgent(store.getSettings(), agent),
      onRemoved: (cleared) => clearAgentHookRemovalPending(store, cleared)
    }).catch((err) => console.warn('[settings] failed to reconcile managed agent hooks:', err))
  }
  if ('uiLanguage' in sanitizedArgs && before.uiLanguage !== result.uiLanguage) {
    await setMainUiLanguage(store.getSettings().uiLanguage)
  }
  refreshWorktreeRootsAfterUpdate(args)
  trackChangedSettings(args)
}

/** Registers desktop profile-state IPC (`session:*`, `settings:*`, `cache:*`, `ui:*`, `onboarding:*`) on the backend. */
export async function registerBackendDesktopStateIpcHandlers(
  opts: RegisterBackendDesktopStateIpcOptions
): Promise<() => void> {
  const { registrar, userDataPath, runtime, store, hasLiveDesktopRenderer, hostSend } = opts
  const applyInitialUiLanguage = (language: GlobalSettings['uiLanguage']) =>
    setMainUiLanguage(language).catch((error: unknown) =>
      console.warn('[i18n] Failed to apply backend UI language:', error)
    )
  const appliedLanguage = store.getSettings().uiLanguage
  await applyInitialUiLanguage(appliedLanguage)
  registerSessionHandlers(store, runtime, registrar, resolveBackendSessionSender)
  ensureChatUiLaunchTipCohort(store)
  registerOnboardingHandlers(store, registrar)

  const unsubscribeSettings = store.onSettingsChanged?.((updates, settings, originId) => {
    if (!hasLiveDesktopRenderer()) {
      return
    }
    const payload = settingsChangedPayload(updates, settings)
    if (Object.keys(payload).length > 0) {
      void hostSend(originId ?? null, 'settings:changed', [payload])
    }
  })

  const unsubscribeAgentHooks = registerSharedAgentHookSettingsHandlers(store, registrar, () => {
    if (hasLiveDesktopRenderer()) {
      void hostSend(null, 'agentHooks:changed', [])
    }
  })
  const { pendingRailSaves, readSettledSettings } = registerSharedSettingsHandlers(
    store,
    registrar,
    { registryRoot: () => userDataPath }
  )
  registrar.handle('settings:set', async (event, args: Partial<GlobalSettings>) => {
    const { handleSettingsSet } = await import('../ipc/settings/settings-set-handler')
    const edit = await handleSettingsSet(store, undefined, event, args, pendingRailSaves, {
      applySideEffects: applyBackendSettingsSideEffects
    })
    await deliverAgentHookSettingsEditNotice(store, event.sender, edit)
    return readSettledSettings()
  })
  const unsubscribeSettingsFile = registerBackendSettingsFileIpc(
    opts,
    applyBackendSettingsSideEffects
  )
  const latestLanguage = store.getSettings().uiLanguage
  if (latestLanguage !== appliedLanguage) {
    await applyInitialUiLanguage(latestLanguage)
  }

  let lastBroadcastUI =
    typeof store.getUI === 'function'
      ? withCommittedStoreTrustedOrcaHooks(store, store.getUI())
      : null
  const broadcastUI = (rawUI: PersistedUIState): void => {
    const ui = withCommittedStoreTrustedOrcaHooks(store, rawUI)
    const prev = lastBroadcastUI
    lastBroadcastUI = ui
    if (
      prev &&
      prev.botSidebarFolders !== ui.botSidebarFolders &&
      persistedUIValuesEqual({ ...prev, botSidebarFolders: ui.botSidebarFolders }, ui)
    ) {
      return
    }
    if (hasLiveDesktopRenderer()) {
      void hostSend(null, 'ui:stateChanged', [ui])
    }
  }
  const unsubscribeUI = store.onUIChanged?.(broadcastUI)
  const unsubscribeTrustedHooks = onCommittedStoreTrustedOrcaHooks(store, broadcastUI)
  registerLazyBackendIpcGroup(registrar, BACKEND_UI_JIRA_FILTER_IPC_CHANNELS, async (ipc) => {
    const { registerUiJiraFilterHandlers } = await import('../ipc/ui-jira-filters-ipc')
    registerUiJiraFilterHandlers(store, ipc)
  })
  registrar.handle('ui:get', () => withCommittedStoreTrustedOrcaHooks(store, store.getUI()))
  registrar.handle('ui:set', (_event, args: Partial<PersistedUIState>) =>
    applyMainWindowUIUpdate(store, args)
  )
  registerSharedUiHandlers(store, registrar)

  return () => {
    unsubscribeSettings?.()
    unsubscribeAgentHooks()
    unsubscribeSettingsFile()
    unsubscribeUI?.()
    unsubscribeTrustedHooks()
    for (const channel of BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
