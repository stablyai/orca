import { saveAgentLaunchMutation } from './save-agent-launch-mutation'
import { InvalidArgumentError } from '../../rpc/rpc-argument-errors'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { allowsPermissionUpdate } from '../../../persistence/applying-settings/worker-permission-update'
import { writesPermissions } from '../../../persistence/loading-store/profile-preferences/worker-permission-commit-state'
import { publishedLegacyChatPermissionMode } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { SharingUnavailableOnHostError } from '#shared/remote-runtime/host-status/sharing-unavailable-on-host'
import { isTeamFeatureBlocked } from '../../../orca-profiles/cloud-auth/active-team-capabilities'
import { applyPRBotAuthorOverride } from '#shared/source-control/review-comments/pr-bot-author-overrides'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '#shared/terminal/quick-commands/terminal-quick-commands'
import { provenAccountId } from '../../agent-session/records/agent-session-account-move'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  selectedClaudeAccount,
  applyNativeChatSessionOptionSettingsMutation
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { NativeChatSessionOptionSettingsMutation } from '#shared/native-chat/input/native-chat-session-options'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { getSettingsFocusedExecutionHostId } from '#shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '#shared/execution-host/default-worktree-host'
import { getDefaultWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { projectChatPreferences } from '../../agent-session/launch/runtime-native-chat-preference-events'
import type { TerminalQuickCommand } from '#shared/terminal/quick-commands/terminal-quick-command-types'
import {
  projectAgentLaunchSettings,
  type AgentLaunchSettings,
  type AgentLaunchSettingsMutation
} from '#shared/agent-launch/choices/agent-launch-settings'
import { composeAgentLaunchProfile } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import {
  buildRuntimeClientSettingsPatch,
  projectHostNotificationSettings,
  projectRuntimeClientSettingsDefaults,
  projectRuntimeClientSettingsUpdateReply,
  runtimeClientSettingsUpdateMovesWorktreeRoots,
  type RuntimeClientSettings,
  type RuntimeClientSettingsUpdate,
  type RuntimeHostDisplayLabelOverrides,
  type RuntimeSharingServicePresence
} from './runtime-client-settings-shape'
import { projectClientReadableSettings } from './client-readable-settings'
import { projectSourceControlLaunchRecipes } from './runtime-client-source-control-ai-projection'
import * as hookReconcile from './runtime-client-settings-hook-reconcile'
import { projectHostOwnedSettings } from '#shared/settings/host-owned-settings'
import { trackAutomaticAccountSwitchingSettingUpdate } from '../../../telemetry/automatic-account-switch-limit-telemetry'

export class RuntimeClientSettingsController {
  private reconciliationGeneration = 0
  private reconciliationTail: Promise<void> = Promise.resolve()

  constructor(
    private readonly store: hookReconcile.SettingsStore | null,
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
    // Pulled out only to keep its place later in the reply.
    const { nativeChatLinkBareGitHubReferences, ...clientReadableSettings } =
      projectClientReadableSettings(settings)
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
      ...clientReadableSettings,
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
      ...projectChatPreferences(settings),
      nativeChatLinkBareGitHubReferences,
      hostNotifications: projectHostNotificationSettings(settings.notifications),
      trackerAccountHost: getSettingsFocusedExecutionHostId(settings),
      // Why projected: a paired client's AI buttons start these actions' agents, and must honour
      // the agent saved for each one as the desktop does. Absent on older hosts.
      sourceControlAi: projectSourceControlLaunchRecipes(settings),
      ...projectRuntimeClientSettingsDefaults(settings, this.isHeadless()),
      hostSettingOverrides: Object.fromEntries(
        [
          ...getHostDisplayLabelOverrides({ hostSettingOverrides: settings.hostSettingOverrides })
        ].map(([hostId, displayLabel]) => [hostId, { displayLabel }])
      ) as RuntimeHostDisplayLabelOverrides
    }
  }

  async update(updates: RuntimeClientSettingsUpdate, desktop = false) {
    if (!this.store?.getSettings || !this.store.updateSettings) {
      throw new Error('runtime_unavailable')
    }
    if (
      updates.agentSkillSharingEnabled !== undefined &&
      this.sharingServices?.skills() === false
    ) {
      throw new SharingUnavailableOnHostError('skills')
    }
    if (updates.artifactSharingEnabled !== undefined) {
      if (this.sharingServices?.artifacts() === false) {
        throw new SharingUnavailableOnHostError('artifacts')
      }
      if (isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)) {
        throw new Error('Artifact sharing is turned off by your team.')
      }
    }
    const state = this.store.workerPermissions
    let beforeSettings = this.store.getSettings()
    const legacy = updates.agentDefaultArgs !== undefined || updates.agentDefaultEnv !== undefined
    const ticket = state?.beginUpdate(
      updates,
      legacy
        ? { ...beforeSettings, ...composeAgentLaunchProfile(beforeSettings, process.platform) }
        : beforeSettings
    )
    const heldProof = hookReconcile.pendingBirthProof()
    let hookResult
    try {
      const pending = hookReconcile.loadAgentHookEdit(this.store, updates, heldProof)
      const hooks = pending ? await pending : null
      if (ticket?.ready) {
        await ticket.ready
      }
      let refused = false
      const deriveBaseEdit = (current: GlobalSettings) => {
        beforeSettings = current
        return buildRuntimeClientSettingsPatch(current, updates, process.platform)
      }
      const canApply = (current: GlobalSettings, patch: Partial<GlobalSettings>) => {
        refused = !allowsPermissionUpdate(current, state?.committed, patch, desktop)
        return !refused
      }
      if (hooks) {
        const saved = await hooks.saveAgentHookEdit(this.store, {}, undefined, {
          deriveBaseEdit,
          canApply
        })
        hookReconcile.trackHookSetting(saved.before, saved.result, updates)
        beforeSettings = saved.before
        hookResult = saved.hookResult
      } else if (legacy || writesPermissions(updates)) {
        if (!this.store.updateSettingsAndFlush) {
          throw new Error('runtime_unavailable')
        }
        await this.store.updateSettingsAndFlush(
          {},
          { notifyListeners: true, deriveUpdates: deriveBaseEdit, canApply }
        )
        if (refused) {
          throw new InvalidArgumentError('Change agent permissions from Agent Settings.')
        }
      } else {
        beforeSettings = this.store.getSettings()
        this.store.updateSettings(
          buildRuntimeClientSettingsPatch(beforeSettings, updates, process.platform),
          { notifyListeners: true }
        )
      }
    } finally {
      ticket?.release()
    }
    if (hookResult && !hookReconcile.isModeOnlyHookEdit(updates)) {
      await hookResult
    }
    const settings = this.store.getSettings()
    hookReconcile.trackHookSetting(beforeSettings, settings, updates, hookResult ? null : undefined)
    trackAutomaticAccountSwitchingSettingUpdate(beforeSettings, settings, updates)
    await hookReconcile.reconcileAgentView(beforeSettings, settings, updates, this.store, heldProof)
    // Nesting or workspaceDir changes move the worktree roots the base-directory watcher follows.
    if (runtimeClientSettingsUpdateMovesWorktreeRoots(updates)) {
      this.notifyReposChanged?.()
    }
    const reconcile = hookReconcile.settingsUpdateHookReconcile(beforeSettings, settings, updates)
    if (reconcile) {
      await this.reconcileManagedAgentHooks({ hermesOnly: reconcile === 'hermes', heldProof })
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

  async mutateAgentLaunch(
    mutation: AgentLaunchSettingsMutation,
    desktop = false
  ): Promise<AgentLaunchSettings> {
    const heldProof = hookReconcile.pendingBirthProof()
    const committed = await saveAgentLaunchMutation(this.store, mutation, desktop)
    if (committed.reconcileHooks || committed.reconcileHermesHooks) {
      void this.reconcileManagedAgentHooks({
        hermesOnly: !committed.reconcileHooks,
        heldProof: heldProof ?? hookReconcile.pendingBirthProof()
      }).catch((error) => {
        console.error(
          '[agent-hooks] Failed to reconcile managed hooks after saving launch settings:',
          error
        )
      })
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
    const settings = this.store.getSettings()
    const record =
      mutation.type === 'apply-picks' && mutation.agent === 'claude' && mutation.sessionId
        ? getStructuredAgentSessionHost()?.deps?.store.getConversation(mutation.sessionId)
        : undefined
    // A live chat can still be running on the previous account after an automatic switch.
    const owner = record?.provider === 'claude' ? provenAccountId(record) : undefined
    const next = applyNativeChatSessionOptionSettingsMutation(
      settings.nativeChatSessionOptions,
      mutation,
      owner === undefined ? selectedClaudeAccount(settings) : owner
    )
    if (next) {
      this.store.updateSettings({ nativeChatSessionOptions: next }, { notifyListeners: true })
    }
  }

  /** `hermesOnly` leaves other agents alone; a full reconcile queued after it covers Hermes too. */
  private reconcileManagedAgentHooks({
    hermesOnly = false,
    heldProof = hookReconcile.pendingBirthProof()
  }: { hermesOnly?: boolean; heldProof?: Promise<void> | null } = {}): Promise<void> {
    const generation = hermesOnly ? this.reconciliationGeneration : ++this.reconciliationGeneration
    const run = () =>
      hookReconcile.runManagedHookReconcile({
        owner: this,
        store: this.store,
        hermesOnly,
        heldProof,
        isCurrent: () => generation === this.reconciliationGeneration
      })
    const reconciliation = this.reconciliationTail.then(() =>
      heldProof ? heldProof.then(run) : run()
    )
    this.reconciliationTail = reconciliation.catch(() => {})
    return reconciliation
  }
}
