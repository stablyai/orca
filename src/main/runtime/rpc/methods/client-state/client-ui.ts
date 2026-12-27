import { isDeepStrictEqual } from 'node:util'
import { workspaceFilterSnapshot } from '#shared/workspace-view/workspace-view-ui-fields'
import { isRepoHiddenFromProjects } from '#shared/project/catalog/hidden-projects'
import {
  getRepoHostIdentity,
  getRepoHostIdentityForParts
} from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import { readMobileProjectSectionsWithWindow } from '../../../sidebar-inputs/catalog/mobile-project-sections-snapshot'
import { normalizeJiraQuickFilterState } from '../../../../../shared/jira/jira-quick-filters'
import { JiraQuickFilterStateParam } from '../../../../../shared/rpc-contract/jira/jira-quick-filter-params'
import {
  normalizeJiraSavedFilterState,
  mutateJiraSavedFilterState
} from '../../../../../shared/jira/jira-saved-filters'
import { JiraSavedFilterMutationParam } from '../../../../../shared/rpc-contract/jira/jira-saved-filter-params'
import {
  omitPairingLocalUiFields,
  type PairedUiState
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { isWorkspaceHostScope } from '../../../../../shared/orcad-migration/orcad-migration-client-state-value-validation'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import { keepSessionPicksOnBot } from '../../../../bots/chats/bot-session-option-picks'
import { assertTeamAllowsBots, botsBlockedByTeam } from '../../../../bots/access/bot-team-policy'
import { withoutSendCheckedEffortPicks } from '../../../../native-chat/agent-session-wire/options/send-checked-effort-picks'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { omitChatNamingForNonDesktopCaller } from '../../../client/settings/runtime-client-settings-shape'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import {
  NativeChatSessionOptionsMutation,
  PRBotAuthorOverrideUpdate,
  SettingsUpdate
} from '../../../../../shared/rpc-contract/client-ui/client-settings-params'
import {
  FeatureInteractionIdParam,
  UiUpdate
} from '../../../../../shared/rpc-contract/client-ui/client-ui-params'
import { UiMutateOrcaHookTrust } from '../../../../../shared/rpc-contract/client-ui/client-ui-hook-trust-params'
import { UiSetWorkspaceNotificationMuted } from '../../../../../shared/rpc-contract/client-ui/client-ui-notification-mute-params'
// Keep schema/PersistedUIState parity assertions in the typecheck graph so drift fails before reaching paired clients.

import { TerminalQuickCommandsUpdate } from '../../../../../shared/rpc-contract/terminal/terminal-quick-command-params'
import { AgentLaunchSettingsMutation } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import {
  assertTerminalQuickCommandMutationReadableForClient,
  projectTerminalQuickCommandsForClient
} from '../terminal/terminal-quick-command-client-capabilities'

function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId' | 'runtime'>
): PairedUiState & Pick<PersistedUIState, 'hideWorkspacesFromOtherDevices'> {
  const committedState: PersistedUIState = {
    ...state,
    trustedOrcaHooks:
      context.runtime.getCommittedTrustedOrcaHooks?.() ?? state.trustedOrcaHooks ?? {}
  }
  const ui = omitPairingLocalUiFields(committedState)
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? { ...ui, hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true }
    : ui
}

type SearchRepo = Pick<Repo, 'id' | 'connectionId' | 'executionHostId' | 'hiddenAt'>

// Use the same publisher as mobileRelay.projectSections. A closed window's last
// snapshot is useful for rendering, but cannot authorize a change to shared filters.
function publishedServerRepos({ runtime }: RpcContext): readonly SearchRepo[] | null {
  const paired = runtime.parts.sidebar.pairedServerRows
  if (paired) {
    return paired.catalogs().flatMap((catalog) => catalog.repos)
  }
  const snapshot = readMobileProjectSectionsWithWindow()
  return snapshot.catalog && runtime.isAuthoritativeWindowLive?.(snapshot.windowId) !== false
    ? snapshot.catalog.repos
    : null
}

function projectsStillVisible(
  { runtime }: RpcContext,
  projects: readonly { repoId: string; hostId: string }[],
  servers: readonly SearchRepo[]
): boolean {
  if (!projects.length) {
    return true
  }
  const visible = new Set(
    runtime
      .listVisibleRepos()
      .filter(
        (repo) => !repo.executionHostId?.startsWith('runtime:') && !isRepoHiddenFromProjects(repo)
      )
      .map(getRepoHostIdentity)
  )
  for (const repo of servers) {
    if (repo.executionHostId?.startsWith('runtime:') && !isRepoHiddenFromProjects(repo)) {
      visible.add(getRepoHostIdentity(repo))
    }
  }
  return projects.every(({ repoId, hostId }) =>
    visible.has(getRepoHostIdentityForParts(repoId, hostId))
  )
}

const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

const projectSettingsForCaller = <T extends { chatNaming?: unknown }>(
  settings: T,
  ctx: RpcContext
): T => (isPairedDesktopPerson(ctx) ? settings : omitChatNamingForNonDesktopCaller(settings))

export const CLIENT_UI_METHODS = [
  defineMethod({
    name: 'ui.getJiraQuickFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) =>
      normalizeJiraQuickFilterState(runtime.getUIState().jiraQuickFilterState)
  }),
  defineMethod({
    name: 'ui.setJiraQuickFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JiraQuickFilterStateParam,
    handler: (params, { runtime }) => {
      const state = normalizeJiraQuickFilterState(params)
      runtime.updateUIState({ jiraQuickFilterState: state })
      return state
    }
  }),
  defineMethod({
    name: 'ui.getJiraSavedFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) =>
      normalizeJiraSavedFilterState(runtime.getUIState().jiraSavedFilterState)
  }),
  defineMethod({
    name: 'ui.mutateJiraSavedFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JiraSavedFilterMutationParam,
    handler: (params, { runtime }) => {
      const state = mutateJiraSavedFilterState(runtime.getUIState().jiraSavedFilterState, params)
      runtime.updateUIState({ jiraSavedFilterState: state })
      return state
    }
  }),
  defineMethod({
    name: 'settings.getAgentLaunch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: (_params, { runtime }) => ({ settings: runtime.clientSettings.getAgentLaunch() })
  }),
  defineMethod({
    name: 'settings.mutateAgentLaunch',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentLaunchSettingsMutation,
    handler: async (params, { runtime }) => ({
      settings: await runtime.clientSettings.mutateAgentLaunch(params)
    })
  }),
  defineMethod({
    name: 'settings.get',
    permission: 'workspace',
    share: 'not-shared',
    // User preferences live on the Mac; the phone's settings screens mirror the desktop's.
    callers: { phone: 'paired-desktop', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: (_params, context) => ({
      settings: projectSettingsForCaller(context.runtime.getClientSettings(), context),
      ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
    })
  }),
  defineMethod({
    name: 'settings.update',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SettingsUpdate,
    handler: async (params, context) => {
      const { runtime, clientKind, caller, plugin } = context
      // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
      if (
        (PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) ||
          params.chatNaming !== undefined) &&
        !isPairedDesktopPerson(context)
      ) {
        throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
      }
      if (
        (params.automaticAccountSwitching !== undefined ||
          params.experimentalAccountSwitching !== undefined ||
          params.pausedAccounts !== undefined) &&
        (clientKind === 'mobile' || plugin || isAgentRpcCaller(caller))
      ) {
        throw new Error('Change automatic account switching from Orca Settings on desktop.')
      }
      // The URL names the server that receives ORCA_GITEA_TOKEN, so only a person may repoint it.
      if (params.giteaApiBaseUrl !== undefined && (plugin || isAgentRpcCaller(caller))) {
        throw new InvalidArgumentError('Change the Gitea server URL from Orca Settings.')
      }
      // Redirecting the workspace root changes where host worktrees live, so only a person may change it.
      if (params.workspaceDir !== undefined && (plugin || isAgentRpcCaller(caller))) {
        throw new InvalidArgumentError('Change the workspace folder from Orca Settings.')
      }
      if (params.botsEnabled !== undefined) {
        assertTeamAllowsBots()
      }
      return {
        settings: projectSettingsForCaller(await runtime.clientSettings.update(params), context),
        ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
      }
    }
  }),
  defineMethod({
    name: 'settings.getTerminalQuickCommands',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    // Keep command bodies (up to ~240 KB) out of unrelated settings reads over paired/relay links.
    handler: (_params, ctx) => ({
      terminalQuickCommands: projectTerminalQuickCommandsForClient(
        ctx.runtime.clientSettings.getTerminalQuickCommands(),
        ctx
      )
    })
  }),
  defineMethod({
    name: 'settings.updateTerminalQuickCommands',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: TerminalQuickCommandsUpdate,
    handler: (params, ctx) => {
      assertTerminalQuickCommandMutationReadableForClient(
        ctx.runtime.clientSettings.getTerminalQuickCommands(),
        params.mutation,
        ctx
      )
      return {
        terminalQuickCommands: projectTerminalQuickCommandsForClient(
          ctx.runtime.clientSettings.updateTerminalQuickCommands(params.mutation),
          ctx
        )
      }
    }
  }),
  defineMethod({
    name: 'settings.updatePRBotAuthorOverride',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: PRBotAuthorOverrideUpdate,
    handler: (params, context) => ({
      settings: projectSettingsForCaller(
        context.runtime.clientSettings.updatePRBotAuthorOverride(params),
        context
      )
    })
  }),
  defineMethod({
    name: 'settings.mutateNativeChatSessionOptions',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: NativeChatSessionOptionsMutation,
    handler: async (params, { runtime }) => {
      const mutation = withoutSendCheckedEffortPicks(params)
      if (mutation.type === 'apply-picks' && mutation.sessionId && mutation.picks.length) {
        const bot = await keepSessionPicksOnBot(runtime.bots, mutation)
        if (!bot && mutation.agent === 'codex') {
          runtime.clientSettings.updateNativeChatSessionOptions(mutation)
        }
      }
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'ui.get',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: (_params, context) => ({ ui: uiForCaller(context.runtime.getUIState(), context) })
  }),
  defineMethod({
    name: 'ui.set',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiUpdate,
    // Keep pairing-local keys in the strict schema for older clients, then strip them here instead of rejecting their whole payload.
    handler: async (params, context) => {
      if (params.trustedOrcaHooks !== undefined && (context.plugin || !isPersonCaller(context))) {
        throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
      }
      const ownPhoneFilter =
        isHostOwnPhone(context) && params.hideWorkspacesFromOtherDevices !== undefined
          ? { hideWorkspacesFromOtherDevices: params.hideWorkspacesFromOtherDevices }
          : {}
      // Why: the wire schema keeps workspaceHostScope a plain string for older clients; drop unknown scopes.
      const { workspaceHostScope, ifWorkspaceSearch, ...uiUpdates } =
        omitPairingLocalUiFields(params)
      if (ifWorkspaceSearch) {
        let servers: readonly SearchRepo[] = []
        if (ifWorkspaceSearch.projects.some(({ hostId }) => hostId.startsWith('runtime:'))) {
          const published = publishedServerRepos(context)
          if (published) {
            servers = published
          } else if (context.mobileRelayHosts) {
            const catalogs = await context.mobileRelayHosts.projectCatalogs()
            // A window may have started publishing while the relay was reading.
            servers = publishedServerRepos(context) ?? catalogs.flatMap((catalog) => catalog.repos)
          }
        }
        // No await between comparing the caller's snapshot and the synchronous UI write.
        const current = context.runtime.requireStore().getUI?.()
        if (
          params.trustedOrcaHooks !== undefined ||
          !current ||
          !isDeepStrictEqual(
            workspaceFilterSnapshot(uiForCaller(current, context)),
            ifWorkspaceSearch.filters
          ) ||
          !projectsStillVisible(context, ifWorkspaceSearch.projects, servers)
        ) {
          throw new InvalidArgumentError(
            'The workspace search changed. Check your filters and retry.'
          )
        }
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match PersistedUIState (ui-state-schema-parity-checks.ts); wider wire values such as host-id lists are not narrowed here.
      const updates = {
        ...uiUpdates,
        ...(isWorkspaceHostScope(workspaceHostScope) ? { workspaceHostScope } : {}),
        ...ownPhoneFilter
      } as Partial<PersistedUIState>
      const persisted =
        updates.trustedOrcaHooks !== undefined
          ? await context.runtime.clientUi.updateWithHookTrust(updates)
          : context.runtime.updateUIState(updates)
      return { ui: uiForCaller(persisted, context) }
    }
  }),
  defineMethod({
    name: 'ui.mutateOrcaHookTrust',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiMutateOrcaHookTrust,
    handler: async (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
      }
      const persisted = await context.runtime.clientUi.mutateHookTrust(params)
      return { ui: uiForCaller(persisted, context) }
    }
  }),
  defineMethod({
    name: 'ui.setWorkspaceNotificationMuted',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiSetWorkspaceNotificationMuted,
    handler: ({ worktreeId, muted }, context) => {
      const next = { ...context.runtime.getUIState().notificationsMutedByWorktree }
      if (muted) {
        next[worktreeId] = true
      } else {
        delete next[worktreeId]
      }
      return {
        ui: uiForCaller(
          context.runtime.updateUIState({ notificationsMutedByWorktree: next }),
          context
        )
      }
    }
  }),
  defineMethod({
    name: 'ui.recordFeatureInteraction',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: FeatureInteractionIdParam,
    handler: (params, context) => ({
      ui: uiForCaller(context.runtime.recordFeatureInteraction(params), context)
    })
  })
]
