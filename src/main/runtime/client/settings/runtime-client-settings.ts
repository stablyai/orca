import { publishedLegacyChatPermissionMode } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { getClaudeAgentViewService } from '../../../claude/agent-view/agent-view-service'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../shared/orca-profiles/orca-cloud-team-policy'
import { SharingUnavailableOnHostError } from '../../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import { isTeamFeatureBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { applyPRBotAuthorOverride } from '../../../../shared/source-control/review-comments/pr-bot-author-overrides'
import { TASK_PROVIDERS } from '../../../../shared/work-items/task-providers'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../../../shared/terminal/quick-commands/terminal-quick-commands'
import { haveSameDisabledTuiAgents } from '../../../../shared/agent-launch/catalog/tui-agent-selection'
import { normalizeSourceControlGroupOrder } from '../../../../shared/source-control/listing/source-control-group-order'
import { applyNativeChatSessionOptionSettingsMutation } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { NativeChatSessionOptionSettingsMutation } from '../../../../shared/native-chat/input/native-chat-session-options'
import { getHostDisplayLabelOverrides } from '../../../../shared/execution-host/host-setting-overrides'
import { getSettingsFocusedExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../shared/execution-host/default-worktree-host'
import { getDefaultWorkspaceCleanupRules } from '../../../../shared/workspace-cleanup/workspace-cleanup-policy'
import { nativeChatQueueFollowUps } from '../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import { nativeChatShowsCiResultLines } from '../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { normalizeDesktopTerminalScrollbackRows } from '../../../../shared/terminal/replay/terminal-scrollback-policy'
import { TERMINAL_DEFAULT_WORD_SEPARATOR } from '../../../../shared/terminal/input/terminal-word-separator'
import type { TerminalQuickCommand } from '../../../../shared/terminal/quick-commands/terminal-quick-command-types'
import { recordManagedHookInstallFailure } from '../../../agent-hooks/installation/install-telemetry'
import { isWslHostOrcadProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { isAgentStatusHooksEnabledForAgent } from '../../../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import { hermesLaunchNeedsPlugin } from '../../../hermes/hermes-arguments-profile'
import { normalizePRAutoRefreshCadence } from '../../../../shared/source-control/hosted-review/review-refresh-policy'
import {
  agentLaunchSettingsMutationUpdates,
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '../../../../shared/agent-launch/choices/agent-launch-settings'
import { composeAgentLaunchProfile } from '../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { agentLaunchSettingsRollbackUpdates } from '../../terminal/launch/agent-launch-settings-rollback'
import {
  buildRuntimeClientSettingsPatch,
  projectHostNotificationSettings,
  projectRuntimeClientSettingsUpdateReply,
  type RuntimeClientSettingsStore,
  type RuntimeClientSettings,
  type RuntimeClientSettingsUpdate,
  type RuntimeHostDisplayLabelOverrides
} from './runtime-client-settings-shape'
import { normalizeNewTabMenuLayout } from '../../../../shared/new-tab-menu/new-tab-menu-layout'
import { hostNativeChatDefaults } from '../../../../shared/native-chat/settings/native-chat-providers'
import { projectSourceControlLaunchRecipes } from './runtime-client-source-control-ai-projection'
import { settingsUpdateHookReconcile } from './runtime-client-settings-hook-reconcile'
import { projectHostOwnedSettings } from '../../../../shared/settings/host-owned-settings'
import { normalizeGitHubSavedFilters } from '../../../../shared/work-items/github-saved-filters'
import { saveGitHubSavedFilters } from '../../../ipc/settings/github-saved-filters-save'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../../telemetry/automatic-account-switch-limit-telemetry'

/** Which Orca cloud services this host registered; headless hosts register none. */
export type RuntimeSharingServicePresence = {
  artifacts(): boolean
  skills(): boolean
}

export class RuntimeClientSettingsController {
  private reconciliationGeneration = 0
  private reconciliationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: RuntimeClientSettingsStore | null,
    private readonly notifyReposChanged: (() => void) | undefined = undefined,
    private readonly sharingServices: RuntimeSharingServicePresence | undefined = undefined,
    private readonly isHeadless: () => boolean = () => false
  ) {}

  get(): RuntimeClientSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    const settings = this.store.getSettings()
    // Older clients read permission from composed argument text, before a stored choice existed.
    const launchProfile = composeAgentLaunchProfile(settings, process.platform)
    return {
      // Withheld without a service: clients treat absence as "ask the host", which names the real cause.
      ...projectHostOwnedSettings(settings, [
        ...(this.sharingServices?.artifacts() === false
          ? (['artifactSharingEnabled'] as const)
          : []),
        ...(this.sharingServices?.skills() === false ? (['agentSkillSharingEnabled'] as const) : [])
      ]),
      defaultTuiAgent: settings.defaultTuiAgent ?? null,
      defaultWorktreeHostId: normalizeDefaultWorktreeHostId(settings.defaultWorktreeHostId),
      newWorkspaceSetupOnly: false,
      disabledTuiAgents: settings.disabledTuiAgents ?? [],
      agentCmdOverrides: settings.agentCmdOverrides ?? {},
      agentDefaultArgs: launchProfile.agentDefaultArgs,
      agentDefaultEnv: launchProfile.agentDefaultEnv,
      agentStatusHooksEnabled: settings.agentStatusHooksEnabled !== false,
      claudeSubagentNavigationEnabled: settings.claudeSubagentNavigationEnabled !== false,
      // Mobile honors this Copy option; absence from older hosts means on (#19770).
      terminalCopyTrimsGutter: settings.terminalCopyTrimsGutter !== false,
      // Mobile honors Scroll to Bottom on Input; absence from older hosts means on.
      terminalScrollOnUserInput: settings.terminalScrollOnUserInput !== false,
      // Phones size their terminal scrollback and word selection the way this desktop's terminals do.
      terminalScrollbackRows: normalizeDesktopTerminalScrollbackRows(
        settings.terminalScrollbackRows
      ),
      terminalWordSeparator: settings.terminalWordSeparator ?? TERMINAL_DEFAULT_WORD_SEPARATOR,
      defaultTaskSource: settings.defaultTaskSource ?? 'github',
      defaultTaskViewPreset: settings.defaultTaskViewPreset ?? 'issues',
      githubSavedFilters: normalizeGitHubSavedFilters(settings.githubSavedFilters),
      visibleTaskProviders: settings.visibleTaskProviders ?? [...TASK_PROVIDERS],
      defaultRepoSelection: settings.defaultRepoSelection ?? null,
      // Persisted settings can violate the paired client's string-array contract.
      defaultLinearTeamSelection: Array.isArray(settings.defaultLinearTeamSelection)
        ? settings.defaultLinearTeamSelection.filter((id): id is string => typeof id === 'string')
        : null,
      githubProjects: settings.githubProjects,
      experimentalNewWorktreeCardStyle: settings.experimentalNewWorktreeCardStyle === true,
      experimentalWorktreeCardV2: settings.experimentalWorktreeCardV2 === true,
      worktreeCardStyleInSettings: settings.worktreeCardStyleInSettings === true,
      worktreeCardDetailsRow: settings.worktreeCardDetailsRow !== false,
      compactWorktreeCards: settings.compactWorktreeCards === true,
      minimaxGroupId: settings.minimaxGroupId ?? '',
      minimaxUsageModels: settings.minimaxUsageModels ?? 'general',
      minimaxEndpoint: settings.minimaxEndpoint ?? 'overseas',
      zcodePlanSite: settings.zcodePlanSite ?? 'zai',
      prBotAuthorOverrides: settings.prBotAuthorOverrides ?? [],
      // Paired clients order their Source Control lists the way this desktop does.
      sourceControlGroupOrder: normalizeSourceControlGroupOrder(settings.sourceControlGroupOrder),
      sourceControlCompareAgainstUpstream: settings.sourceControlCompareAgainstUpstream === true,
      prAutoRefresh: normalizePRAutoRefreshCadence(settings.prAutoRefresh),
      diffShowWhitespace: settings.diffShowWhitespace === true,
      // Paired clients render the same + menu customization they can edit.
      newTabMenuLayout: normalizeNewTabMenuLayout(settings.newTabMenuLayout),
      floatingTerminalNewTabMenuLayout: normalizeNewTabMenuLayout(
        settings.floatingTerminalNewTabMenuLayout
      ),
      ...(this.sharingServices?.artifacts() === false
        ? {}
        : {
            artifactSharingBlockedByTeam: isTeamFeatureBlocked(
              ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing
            )
          }),
      worktreeVisibilityDefaults: settings.worktreeVisibilityDefaults ?? { external: 'hide' },
      workspaceCleanupPolicy: settings.workspaceCleanupPolicy ?? getDefaultWorkspaceCleanupRules(),
      machineName: settings.machineName ?? '',
      // A paired browser dictates through this host, which refuses unless these allow it.
      voice: {
        enabled: settings.voice?.enabled === true,
        sttModel: settings.voice?.sttModel ?? ''
      },
      nativeChatPermissionMode: publishedLegacyChatPermissionMode(settings),
      // Mirror the host preference; delivery still depends on queue capability.
      nativeChatQueueFollowUps: nativeChatQueueFollowUps(settings),
      // Resolved, so a phone can tell a reported value from an older host's absence.
      nativeChatCiResultLines: nativeChatShowsCiResultLines(settings),
      hostNotifications: projectHostNotificationSettings(settings.notifications),
      trackerAccountHost: getSettingsFocusedExecutionHostId(settings),
      // Why projected: a paired client's AI buttons start these actions' agents, and must honour
      // the agent saved for each one as the desktop does. Absent on older hosts.
      sourceControlAi: projectSourceControlLaunchRecipes(settings),
      nativeChatDefaults: hostNativeChatDefaults(settings, this.isHeadless()),
      hostSettingOverrides: Object.fromEntries(
        [
          ...getHostDisplayLabelOverrides({ hostSettingOverrides: settings.hostSettingOverrides })
        ].map(([hostId, displayLabel]) => [hostId, { displayLabel }])
      ) as RuntimeHostDisplayLabelOverrides
    }
  }

  async update(updates: RuntimeClientSettingsUpdate) {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    if (
      updates.agentSkillSharingEnabled !== undefined &&
      this.sharingServices?.skills() === false
    ) {
      throw new SharingUnavailableOnHostError()
    }
    if (updates.artifactSharingEnabled !== undefined) {
      if (this.sharingServices?.artifacts() === false) {
        throw new SharingUnavailableOnHostError()
      }
      if (isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)) {
        throw new Error('Artifact sharing is turned off by your team.')
      }
    }
    const { githubSavedFilters, expectedGitHubSavedFilters, ...otherUpdates } = updates
    if (githubSavedFilters !== undefined) {
      // Why first: a refused list must reject the update before any of it is applied.
      await saveGitHubSavedFilters(this.store, githubSavedFilters, expectedGitHubSavedFilters)
    }
    const beforeSettings = this.store.getSettings()
    // Legacy clients can select an agent or a shell, but cannot select None.
    const patch = buildRuntimeClientSettingsPatch(beforeSettings, otherUpdates, process.platform)
    this.store.updateSettings(patch, { notifyListeners: true })
    const settings = this.store.getSettings()
    trackAutomaticAccountSwitchingSettingUpdate(beforeSettings, settings, updates)
    await getClaudeAgentViewService().reconcile(settings)
    // Nesting moves the worktree roots the base-directory watcher follows.
    if (updates.worktreeVisibilityDefaults !== undefined || updates.nestWorkspaces !== undefined) {
      this.notifyReposChanged?.()
    }
    const reconcile = settingsUpdateHookReconcile(beforeSettings, settings, updates)
    if (reconcile) {
      await this.reconcileManagedAgentHooks({ hermesOnly: reconcile === 'hermes' })
    }
    return projectRuntimeClientSettingsUpdateReply(this.get(), updates)
  }

  getTerminalQuickCommands(): TerminalQuickCommand[] {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return this.store.getSettings().terminalQuickCommands ?? []
  }

  getAgentLaunch(): AgentLaunchSettings {
    if (!this.store?.getSettings) {
      throw new Error('runtime_unavailable')
    }
    return projectAgentLaunchSettings(this.store.getSettings(), process.platform)
  }

  async mutateAgentLaunch(mutation: AgentLaunchSettingsMutation): Promise<AgentLaunchSettings> {
    const store = this.store
    if (!store?.getSettings || !store.updateSettings || !store.runDurableMutation) {
      throw new Error('runtime_unavailable')
    }
    const applySettings = store.updateSettings.bind(store)
    const committed = await store.runDurableMutation(() => {
      const before = store.getSettings()
      const updates = agentLaunchSettingsMutationUpdates(before, mutation, process.platform)
      applySettings(updates, { notifyListeners: true })
      const applied = store.getSettings()
      return {
        value: {
          settings: projectAgentLaunchSettings(applied, process.platform),
          reconcileHooks:
            updates.disabledTuiAgents !== undefined &&
            !haveSameDisabledTuiAgents(before.disabledTuiAgents, applied.disabledTuiAgents),
          reconcileHermesHooks: hermesLaunchNeedsPlugin(before, applied)
        },
        rollback: () => {
          const rollback = agentLaunchSettingsRollbackUpdates(
            before,
            applied,
            store.getSettings(),
            updates
          )
          if (Object.keys(rollback).length > 0) {
            applySettings(rollback, { notifyListeners: true })
          }
        }
      }
    })
    if (committed.reconcileHooks || committed.reconcileHermesHooks) {
      void this.reconcileManagedAgentHooks({ hermesOnly: !committed.reconcileHooks }).catch(
        (error) => {
          console.error(
            '[agent-hooks] Failed to reconcile managed hooks after saving launch settings:',
            error
          )
        }
      )
    }
    return committed.settings
  }

  updateTerminalQuickCommands(mutation: TerminalQuickCommandMutation): TerminalQuickCommand[] {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.getTerminalQuickCommands()
    const next = applyTerminalQuickCommandMutation(current, mutation)
    this.store.updateSettings({ terminalQuickCommands: next }, { notifyListeners: true })
    return this.getTerminalQuickCommands()
  }

  updatePRBotAuthorOverride(args: { author: string; isBot: boolean }): RuntimeClientSettings {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const current = this.store.getSettings().prBotAuthorOverrides
    this.store.updateSettings(
      { prBotAuthorOverrides: applyPRBotAuthorOverride(current, args.author, args.isBot) },
      { notifyListeners: true }
    )
    return this.get()
  }

  updateNativeChatSessionOptions(mutation: NativeChatSessionOptionSettingsMutation): void {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    const next = applyNativeChatSessionOptionSettingsMutation(
      this.store.getSettings().nativeChatSessionOptions,
      mutation
    )
    if (next) {
      this.store.updateSettings({ nativeChatSessionOptions: next }, { notifyListeners: true })
    }
  }

  /** `hermesOnly` leaves other agents alone; a full reconcile queued after it covers Hermes too. */
  private reconcileManagedAgentHooks({ hermesOnly = false } = {}): Promise<void> {
    const generation = hermesOnly ? this.reconciliationGeneration : ++this.reconciliationGeneration
    const reconciliation = this.reconciliationTail.then(async () => {
      const settings = this.store?.getSettings()
      if (generation !== this.reconciliationGeneration || !settings) {
        return
      }
      const { applyAgentStatusHooksEnabled } =
        await import('../../../agent-hooks/installation/managed-agent-hook-controls')
      await applyAgentStatusHooksEnabled(settings.agentStatusHooksEnabled !== false, settings, {
        agents: hermesOnly ? ['hermes'] : undefined,
        // R42, COMPAT(wsl-bridge): the bridge's panes in this distro share these entries; drop at D4.
        keepSharedEntries: isWslHostOrcadProcess(),
        shouldHydrateShellPath: getAppEnvironment().isPackaged(),
        onInstallError: recordManagedHookInstallFailure,
        shouldContinue: (agent) => {
          const current = this.store?.getSettings()
          return current !== undefined && isAgentStatusHooksEnabledForAgent(current, agent)
        }
      })
    })
    this.reconciliationTail = reconciliation.catch(() => {})
    return reconciliation
  }
}
