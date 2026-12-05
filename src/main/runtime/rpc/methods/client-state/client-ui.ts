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
import { keepSessionPicksOnBot } from '../../../../bots/bot-session-option-picks'
import { assertTeamAllowsBots, botsBlockedByTeam } from '../../../../bots/bot-team-policy'
import { withoutSendCheckedEffortPicks } from '../../../../native-chat/agent-session-wire/options/send-checked-effort-picks'
import { isHostOwnPhone } from '../../callers/host-own-phone'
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
import { UiSetWorkspaceNotificationMuted } from '../../../../../shared/rpc-contract/client-ui/client-ui-notification-mute-params'
// Keep schema/PersistedUIState parity assertions in the typecheck graph so drift fails before reaching paired clients.

import { TerminalQuickCommandsUpdate } from '../../../../../shared/rpc-contract/terminal/terminal-quick-command-params'
import { AgentLaunchSettingsMutation } from '../../../../../shared/rpc-contract/agent-launch/agent-launch-settings-params'
import {
  assertTerminalQuickCommandMutationReadableForClient,
  projectTerminalQuickCommandsForClient
} from '../terminal/terminal-quick-command-client-capabilities'
import { DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { resolveHideDefaultBranchWorkspace } from '../../../../../shared/workspace-view/default-branch-visibility'

/** Persists default-branch hide writes into the separate R6 key so legacy hideDefaultBranchWorkspace never turns true for pre-PR rollbacks. */
export function normalizeDefaultBranchUiUpdates(
  updates: Partial<PersistedUIState>
): Partial<PersistedUIState> {
  if (
    updates.defaultBranchHidden === undefined &&
    updates.hideDefaultBranchWorkspace === undefined
  ) {
    return updates
  }
  const { hideDefaultBranchWorkspace, ...rest } = updates
  const nextHidden =
    updates.defaultBranchHidden !== undefined
      ? updates.defaultBranchHidden
      : hideDefaultBranchWorkspace
  return { ...rest, defaultBranchHidden: nextHidden }
}

export function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId' | 'clientCapabilities'>
): PairedUiState & Pick<PersistedUIState, 'hideWorkspacesFromOtherDevices'> {
  const ui = omitPairingLocalUiFields(state)
  const effectiveHide = resolveHideDefaultBranchWorkspace(state)
  // Older paired clients lack the per-project sibling floor and would hide single-checkout default projects.
  const isLegacyClient =
    context.clientKind !== undefined &&
    !context.clientCapabilities?.includes(DEFAULT_BRANCH_HIDE_SIBLING_FLOOR_CLIENT_CAPABILITY)
  let projected: PairedUiState
  if (isLegacyClient) {
    const { defaultBranchHidden: _omitted, ...legacyUi } = ui
    projected = { ...legacyUi, hideDefaultBranchWorkspace: false }
  } else {
    projected = {
      ...ui,
      hideDefaultBranchWorkspace: effectiveHide,
      // Always present, read as the desktop reads it, so a phone tells this host from one that cannot save it.
      defaultBranchHiddenNoticeSeen: state.defaultBranchHiddenNoticeSeen === true
    }
  }
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? {
        ...projected,
        hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true
      }
    : projected
}

export const CLIENT_UI_METHODS = [
  defineMethod({
    name: 'ui.getJiraQuickFilters',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) =>
      normalizeJiraQuickFilterState(runtime.getUIState().jiraQuickFilterState)
  }),
  defineMethod({
    name: 'ui.setJiraQuickFilters',
    permission: 'workspace',
    share: 'not-shared',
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
    params: null,
    handler: (_params, { runtime }) =>
      normalizeJiraSavedFilterState(runtime.getUIState().jiraSavedFilterState)
  }),
  defineMethod({
    name: 'ui.mutateJiraSavedFilters',
    permission: 'workspace',
    share: 'not-shared',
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
    params: null,
    handler: (_params, { runtime }) => ({ settings: runtime.getClientAgentLaunchSettings() })
  }),
  defineMethod({
    name: 'settings.mutateAgentLaunch',
    permission: 'settings-write',
    share: 'not-shared',
    params: AgentLaunchSettingsMutation,
    handler: async (params, { runtime }) => ({
      settings: await runtime.mutateClientAgentLaunchSettings(params)
    })
  }),
  defineMethod({
    name: 'settings.get',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => ({
      settings: runtime.getClientSettings(),
      ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
    })
  }),
  defineMethod({
    name: 'settings.update',
    permission: 'settings-write',
    share: 'not-shared',
    params: SettingsUpdate,
    handler: async (params, context) => {
      const { runtime, callerScope, clientKind, caller, plugin } = context
      // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
      if (
        PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) &&
        !(
          callerScope?.kind === 'runtime-paired' &&
          !callerScope.browser &&
          context.caller?.kind === 'paired-device' &&
          isPersonCaller(context)
        )
      ) {
        throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
      }
      if (
        (params.automaticAccountSwitching !== undefined ||
          params.experimentalAccountSwitching !== undefined) &&
        (clientKind === 'mobile' || plugin || isAgentRpcCaller(caller))
      ) {
        throw new Error('Change automatic account switching from Orca Settings on desktop.')
      }
      if (params.botsEnabled !== undefined) {
        assertTeamAllowsBots()
      }
      return {
        settings: await runtime.updateClientSettings(params),
        ...(botsBlockedByTeam() ? { botsBlockedByTeam: true } : {})
      }
    }
  }),
  defineMethod({
    name: 'settings.getTerminalQuickCommands',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    // Keep command bodies (up to ~240 KB) out of unrelated settings reads over paired/relay links.
    handler: (_params, ctx) => ({
      terminalQuickCommands: projectTerminalQuickCommandsForClient(
        ctx.runtime.getClientTerminalQuickCommands(),
        ctx
      )
    })
  }),
  defineMethod({
    name: 'settings.updateTerminalQuickCommands',
    permission: 'settings-write',
    share: 'not-shared',
    params: TerminalQuickCommandsUpdate,
    handler: (params, ctx) => {
      assertTerminalQuickCommandMutationReadableForClient(
        ctx.runtime.getClientTerminalQuickCommands(),
        params.mutation,
        ctx
      )
      return {
        terminalQuickCommands: projectTerminalQuickCommandsForClient(
          ctx.runtime.updateClientTerminalQuickCommands(params.mutation),
          ctx
        )
      }
    }
  }),
  defineMethod({
    name: 'settings.updatePRBotAuthorOverride',
    permission: 'settings-write',
    share: 'not-shared',
    params: PRBotAuthorOverrideUpdate,
    handler: (params, { runtime }) => ({
      settings: runtime.updateClientPRBotAuthorOverride(params)
    })
  }),
  defineMethod({
    name: 'settings.mutateNativeChatSessionOptions',
    permission: 'settings-write',
    share: 'not-shared',
    params: NativeChatSessionOptionsMutation,
    handler: async (params, { runtime }) => {
      const mutation = withoutSendCheckedEffortPicks(params)
      if (mutation.type === 'apply-picks' && mutation.picks.length === 0) {
        return { ok: true as const }
      }
      if (!(await keepSessionPicksOnBot(runtime.bots, mutation))) {
        runtime.updateClientNativeChatSessionOptions(mutation)
      }
      return { ok: true as const }
    }
  }),
  defineMethod({
    name: 'ui.get',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, context) => ({ ui: uiForCaller(context.runtime.getUIState(), context) })
  }),
  defineMethod({
    name: 'ui.set',
    permission: 'workspace',
    share: 'not-shared',
    params: UiUpdate,
    // Keep pairing-local keys in the strict schema for older clients, then strip them here instead of rejecting their whole payload.
    handler: (params, context) => {
      const ownPhoneFilter =
        isHostOwnPhone(context) && params.hideWorkspacesFromOtherDevices !== undefined
          ? { hideWorkspacesFromOtherDevices: params.hideWorkspacesFromOtherDevices }
          : {}
      // Why: the wire schema keeps workspaceHostScope a plain string for older clients; drop unknown scopes.
      const { workspaceHostScope, ...uiUpdates } = omitPairingLocalUiFields(params)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match PersistedUIState (ui-state-schema-parity-checks.ts); wider wire values such as host-id lists are not narrowed here.
      const updates = normalizeDefaultBranchUiUpdates({
        ...uiUpdates,
        ...(isWorkspaceHostScope(workspaceHostScope) ? { workspaceHostScope } : {}),
        ...ownPhoneFilter
      } as Partial<PersistedUIState>)
      return { ui: uiForCaller(context.runtime.updateUIState(updates), context) }
    }
  }),
  defineMethod({
    name: 'ui.setWorkspaceNotificationMuted',
    permission: 'workspace',
    share: 'not-shared',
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
    params: FeatureInteractionIdParam,
    handler: (params, context) => ({
      ui: uiForCaller(context.runtime.recordFeatureInteraction(params), context)
    })
  })
]
