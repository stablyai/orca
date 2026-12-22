import type { ActivityMarkPatch } from '../../shared/agent-status/activity-marks/activity-mark-patch'
import { isAgentStatusHooksEnabledForAgent } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { haveSameDisabledTuiAgents } from '../../shared/agent-launch/catalog/tui-agent-selection'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS,
  BACKEND_UI_JIRA_FILTER_IPC_CHANNELS
} from '../../shared/backend/backend-desktop-state-ipc-channels'
import type { BackendCoreIpcHostSendChannel } from '../../shared/backend/backend-runtime-contract'
import { persistedUIValuesEqual } from '../../shared/collections/persisted-ui-equality'
import { isFeatureInteractionId } from '../../shared/feature-education/interactions/feature-interactions'
import type { PersistedState } from '../../shared/orca-profiles/persisted-state-types'
import type { PersistedUIState } from '../../shared/orca-profiles/persisted-ui-state-types'
import {
  isPerfNoticeOff,
  PERF_NOTICE_IDS,
  type PerfNoticeId,
  withPerfNoticeOff
} from '../../shared/perf-notices/perf-notice-settings'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  SETTINGS_CHANGED_WHITELIST,
  type SettingsChangedKey
} from '../../shared/telemetry/schemas/telemetry-property-schemas'
import {
  sharedCodexServersEnabled,
  withEffectiveSharedCodexServersSetting
} from '../codex/app-server/shared-servers/codex-shared-server-rollout'
import { keepMainRecordedPREntries } from '../github/pull-requests/refresh/main-recorded-pr-entries'
import { hermesLaunchNeedsPlugin } from '../hermes/hermes-arguments-profile'
import { freehandLaunchNeedsHooks } from '../freehand/hook-settings'
import type { AgentHookIpcRegistrar } from '../ipc/agent-hooks/agent-hooks'
import { registerOnboardingHandlers } from '../ipc/onboarding'
import { readSettingsWithRuntimeEnvironmentPreference } from '../ipc/runtime-environments/catalog/runtime-environment-preference'
import { registerSessionHandlers } from '../ipc/session'
import type { SessionSenderResolver } from '../ipc/session-write-trace'
import { scheduleCurrentWorktreeBaseDirectoryWatcherSync } from '../ipc/worktrees/creation/worktree-base-directory-watcher'
import type { Store } from '../persistence/loading-store/store'
import { isWslMoveWindowWriteHeld } from '../persistence/moving-wsl-projects/quiescence/wsl-move-window-write-hold'
import { activityMarkRegistryFor } from '../runtime/client/activity-marks/activity-mark-registry'
import {
  onCommittedStoreTrustedOrcaHooks,
  updateStoreUIWithHookTrust,
  withCommittedStoreTrustedOrcaHooks
} from '../runtime/client/mutate-trusted-orca-hooks'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerBackendSettingsFileIpc } from './backend-settings-file-ipc'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../telemetry/automatic-account-switch-limit-telemetry'
import { ensureChatUiLaunchTipCohort } from '../telemetry/chat-ui-launch-tip-cohort'
import { track } from '../telemetry/client'
import { prepareLocalWorktreeRootsForRepos } from '../workspaces/creation/worktree-root-preparation'
import { registerLazyBackendIpcGroup, resolveBackendSenderWindow } from './backend-core-ipc-host'

const SETTINGS_CHANGED_WHITELIST_SET = new Set<string>(SETTINGS_CHANGED_WHITELIST)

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
  if (
    'experimentalAgentDashboardPopout' in sanitizedArgs &&
    before.experimentalAgentDashboardPopout !== result.experimentalAgentDashboardPopout
  ) {
    track('agent_dashboard_enabled', { enabled: result.experimentalAgentDashboardPopout === true })
  }
  trackAutomaticAccountSwitchingSettingUpdate(before, result, sanitizedArgs)
  const hookChanged =
    ('agentStatusHooksEnabled' in sanitizedArgs &&
      (result.agentStatusHooksEnabled ||
        before.agentStatusHooksEnabled !== result.agentStatusHooksEnabled)) ||
    ('disabledTuiAgents' in sanitizedArgs &&
      !haveSameDisabledTuiAgents(before.disabledTuiAgents, result.disabledTuiAgents))
  const targetedAgents = hookChanged
    ? []
    : (['hermes', 'freehand'] as const).filter((agent) =>
        agent === 'hermes'
          ? hermesLaunchNeedsPlugin(before, result)
          : freehandLaunchNeedsHooks(before, result)
      )
  if (
    hookChanged ||
    'claudeSubagentNavigationEnabled' in sanitizedArgs ||
    before.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR !==
      result.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR
  ) {
    const { getClaudeAgentViewService } = await import('../claude/agent-view/agent-view-service')
    await getClaudeAgentViewService().reconcile(result)
  }
  if (!args.managedHooksDispatched && (hookChanged || targetedAgents.length > 0)) {
    const [{ applyAgentStatusHooksEnabled }, { recordManagedHookInstallFailure }] =
      await Promise.all([
        import('../agent-hooks/installation/managed-agent-hook-controls'),
        import('../agent-hooks/installation/install-telemetry')
      ])
    await applyAgentStatusHooksEnabled(result.agentStatusHooksEnabled, result, {
      agents: hookChanged ? undefined : targetedAgents,
      userInitiated: true,
      shouldHydrateShellPath: getAppEnvironment().isPackaged(),
      onInstallError: recordManagedHookInstallFailure,
      shouldContinue: (agent) => isAgentStatusHooksEnabledForAgent(store.getSettings(), agent)
    }).catch((err) => console.warn('[settings] failed to reconcile managed agent hooks:', err))
  }
  if (
    ('workspaceDir' in sanitizedArgs && before.workspaceDir !== result.workspaceDir) ||
    ('nestWorkspaces' in sanitizedArgs && before.nestWorkspaces !== result.nestWorkspaces)
  ) {
    void prepareLocalWorktreeRootsForRepos(store)
    scheduleCurrentWorktreeBaseDirectoryWatcherSync()
  }
  for (const key of Object.keys(sanitizedArgs)) {
    const afterValue = Reflect.get(result, key)
    if (
      SETTINGS_CHANGED_WHITELIST_SET.has(key) &&
      Reflect.get(before, key) !== afterValue &&
      typeof afterValue === 'boolean'
    ) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: SETTINGS_CHANGED_WHITELIST_SET guards membership in SettingsChangedKey.
      track('settings_changed', { setting_key: key as SettingsChangedKey, value_kind: 'bool' })
    }
  }
}

/** Registers desktop profile-state IPC (`session:*`, `settings:*`, `cache:*`, `ui:*`, `onboarding:*`) on the backend. */
export function registerBackendDesktopStateIpcHandlers(
  opts: RegisterBackendDesktopStateIpcOptions
): () => void {
  const { registrar, userDataPath, runtime, store, hasLiveDesktopRenderer, hostSend } = opts
  registerSessionHandlers(store, runtime, registrar, resolveBackendSessionSender)
  ensureChatUiLaunchTipCohort(store)
  registerOnboardingHandlers(store, registrar)

  const unsubscribeSettings = store.onSettingsChanged?.((updates, settings, originId) => {
    if (!hasLiveDesktopRenderer()) {
      return
    }
    const rendererUpdates =
      'experimentalSharedCodexServers' in updates ||
      'experimentalSharedCodexServersUserSet' in updates
        ? { ...updates, experimentalSharedCodexServers: sharedCodexServersEnabled(settings) }
        : updates
    void hostSend(originId ?? null, 'settings:changed', [rendererUpdates])
  })

  const pendingRailSaves = new Set<Promise<GlobalSettings>>()
  const readSettledSettings = async (): Promise<GlobalSettings> => {
    while (pendingRailSaves.size) {
      await Promise.allSettled(pendingRailSaves)
    }
    return withEffectiveSharedCodexServersSetting(store.getSettings())
  }
  registrar.handle('settings:get', async () => {
    await readSettingsWithRuntimeEnvironmentPreference(store, userDataPath)
    return readSettledSettings()
  })
  registrar.handle('settings:set', async (event, args: Partial<GlobalSettings>) => {
    const { handleSettingsSet } = await import('../ipc/settings/settings-set-handler')
    await handleSettingsSet(store, undefined, event, args, pendingRailSaves, {
      applySideEffects: applyBackendSettingsSideEffects
    })
    return readSettledSettings()
  })
  const unsubscribeSettingsFile = registerBackendSettingsFileIpc(
    opts,
    applyBackendSettingsSideEffects
  )
  registrar.handle(
    'settings:set-perf-notice-off',
    (_event, args: { id: PerfNoticeId; off: boolean }) => {
      if (!args || !PERF_NOTICE_IDS.includes(args.id) || typeof args.off !== 'boolean') {
        throw new Error('Invalid performance notice preference')
      }
      const current = store.getSettings()
      if (isPerfNoticeOff(current, args.id) !== args.off) {
        store.updateSettings(
          { perfNoticesOff: withPerfNoticeOff(current, args.id, args.off) },
          { notifyListeners: true }
        )
      }
    }
  )
  registrar.handle(
    'settings:update-pr-bot-author-override',
    async (event, args: { author: string; isBot: boolean }) => {
      const { applyPRBotAuthorOverride } =
        await import('../../shared/source-control/review-comments/pr-bot-author-overrides')
      const prBotAuthorOverrides = applyPRBotAuthorOverride(
        store.getSettings().prBotAuthorOverrides,
        args.author,
        args.isBot
      )
      store.updateSettings(
        { prBotAuthorOverrides },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
    }
  )
  registrar.handle(
    'settings:set-active-runtime-environment-preference',
    async (event, args: { environmentId?: unknown }): Promise<GlobalSettings> => {
      const rawId = args?.environmentId
      if (rawId !== null && typeof rawId !== 'string') {
        throw new Error('Invalid default host for new projects')
      }
      const trimmed = rawId?.trim() || null
      let environmentId: string | null = null
      if (trimmed) {
        const mod = await import('../../shared/remote-runtime/host-store/runtime-environment-store')
        environmentId = (await mod.resolveEnvironment(userDataPath, trimmed)).id
      }
      store.updateSettings(
        { activeRuntimeEnvironmentId: environmentId },
        { notifyListeners: true, originWebContentsId: event.sender.id }
      )
      return readSettledSettings()
    }
  )
  registrar.handle('cache:getGitHub', () => store.getGitHubCache())
  registrar.handle('cache:setGitHub', (_e, args: { cache: PersistedState['githubCache'] }) => {
    store.setGitHubCache(keepMainRecordedPREntries(store, args.cache, store.getGitHubCache()))
  })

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
  registrar.handle('ui:set', async (_event, args: Partial<PersistedUIState>) => {
    if (isWslMoveWindowWriteHeld()) {
      if (args.appRailIntroSeen === true) {
        throw new Error('Cannot record App rail intro while moving workspaces')
      }
      return
    }
    if (args.trustedOrcaHooks !== undefined) {
      await updateStoreUIWithHookTrust(store, args)
    } else {
      store.updateUI(args)
    }
    if (args.appRailIntroSeen === true) {
      await store.flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
    }
  })
  registrar.handle('ui:patchActivityMarks', (_event, patch: ActivityMarkPatch, live?: unknown) => {
    if (!isWslMoveWindowWriteHeld()) {
      const liveKeys =
        Array.isArray(live) && live.every((key) => typeof key === 'string') ? live : undefined
      activityMarkRegistryFor(store).apply(patch, liveKeys)
    }
  })
  registrar.handle('ui:recordFeatureInteraction', (_event, id: unknown) => {
    if (!isFeatureInteractionId(id)) {
      throw new Error('invalid_feature_interaction_id')
    }
    return store.recordFeatureInteraction(id)
  })

  return () => {
    unsubscribeSettings?.()
    unsubscribeSettingsFile()
    unsubscribeUI?.()
    unsubscribeTrustedHooks()
    for (const channel of BACKEND_DESKTOP_STATE_IPC_INVOKE_CHANNELS) {
      registrar.removeHandler?.(channel)
    }
  }
}
