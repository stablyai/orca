import { assertSettingsWriteAllowed, isPairedDesktopPerson } from './settings-write-access'
import type { HostUiReply } from '#shared/rpc-contract/client-ui/client-ui-rpc-results'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import { normalizeJiraQuickFilterState } from '../../../../../shared/jira/jira-quick-filters'
import { JiraQuickFilterStateParam } from '../../../../../shared/rpc-contract/jira/jira-quick-filter-params'
import {
  normalizeJiraSavedFilterState,
  mutateJiraSavedFilterState
} from '../../../../../shared/jira/jira-saved-filters'
import { JiraSavedFilterMutationParam } from '../../../../../shared/rpc-contract/jira/jira-saved-filter-params'
import {
  omitPairingLocalUiFields,
  type PairingLocalUiField
} from '../../../../../shared/remote-runtime/pairing/pairing-local-ui-fields'
import type { PersistedUIState } from '../../../../../shared/orca-profiles/persisted-ui-state-types'
import { isWorkspaceHostScope } from '../../../../../shared/orcad-migration/orcad-migration-client-state-value-validation'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { remembersInteractiveChatPicks } from '#shared/native-chat/input/native-chat-session-options'
import { changeOriginOf } from '../../callers/rpc-change-origin'
import { botsBlockedByTeam } from '../../../../bots/access/bot-team-policy'
import { withoutSendCheckedEffortPicks } from '../../../../native-chat/agent-session-wire/options/send-checked-effort-picks'
import { isHostOwnPhone } from '../../callers/host-own-phone'
import { omitChatNamingForNonDesktopCaller } from '../../../client/settings/runtime-client-settings-shape'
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
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

type BlockedByTeam = AddedReplyField<RpcResultByMethod['settings.get'], 'botsBlockedByTeam'>
type UpdatedAgentHookStatuses = AddedReplyField<
  RpcResultByMethod['settings.update'],
  'agentHookStatuses'
>
type NeverSent = Partial<
  Record<Exclude<PairingLocalUiField, 'hideWorkspacesFromOtherDevices'>, never>
>

function uiForCaller(
  state: PersistedUIState,
  context: Pick<RpcContext, 'clientKind' | 'pairedDeviceParentId' | 'runtime'>
): HostUiReply['ui'] & NeverSent {
  const committedState: PersistedUIState = {
    ...state,
    trustedOrcaHooks: context.runtime.parts.commands.getCommittedTrustedOrcaHooks()
  }
  const ui = omitPairingLocalUiFields(committedState)
  // Presence tells the phone this host shares the filter; older hosts omit it, preserving the phone's local value.
  return isHostOwnPhone(context)
    ? { ...ui, hideWorkspacesFromOtherDevices: state.hideWorkspacesFromOtherDevices === true }
    : ui
}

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
    handler: (_params, { runtime }): RpcResultByMethod['ui.getJiraQuickFilters'] =>
      normalizeJiraQuickFilterState(runtime.parts.commands.getUIState().jiraQuickFilterState)
  }),
  defineMethod({
    name: 'ui.setJiraQuickFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JiraQuickFilterStateParam,
    handler: (params, { runtime }): RpcResultByMethod['ui.setJiraQuickFilters'] => {
      const state = normalizeJiraQuickFilterState(params)
      runtime.parts.commands.updateUIState({ jiraQuickFilterState: state })
      return state
    }
  }),
  defineMethod({
    name: 'ui.getJiraSavedFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }): RpcResultByMethod['ui.getJiraSavedFilters'] =>
      normalizeJiraSavedFilterState(runtime.parts.commands.getUIState().jiraSavedFilterState)
  }),
  defineMethod({
    name: 'ui.mutateJiraSavedFilters',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: JiraSavedFilterMutationParam,
    handler: (params, { runtime }): RpcResultByMethod['ui.mutateJiraSavedFilters'] => {
      const state = mutateJiraSavedFilterState(
        runtime.parts.commands.getUIState().jiraSavedFilterState,
        params
      )
      runtime.parts.commands.updateUIState({ jiraSavedFilterState: state })
      return state
    }
  }),
  defineMethod({
    name: 'settings.getAgentLaunch',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: (_params, { runtime }): RpcResultByMethod['settings.getAgentLaunch'] => ({
      settings: runtime.parts.commands.clientSettings.getAgentLaunch()
    })
  }),
  defineMethod({
    name: 'settings.mutateAgentLaunch',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: AgentLaunchSettingsMutation,
    handler: async (
      params,
      { runtime }
    ): Promise<RpcResultByMethod['settings.mutateAgentLaunch']> => ({
      settings: await runtime.parts.commands.clientSettings.mutateAgentLaunch(params)
    })
  }),
  defineMethod({
    name: 'settings.get',
    permission: 'workspace',
    share: 'not-shared',
    // User preferences live on the Mac; the phone's settings screens mirror the desktop's.
    callers: { phone: 'paired-desktop', teammate: 'refused', viewWindow: 'own-fact' },
    params: null,
    handler: (_params, context): RpcResultByMethod['settings.get'] => ({
      settings: projectSettingsForCaller(context.runtime.parts.host.getClientSettings(), context),
      ...(botsBlockedByTeam() ? ({ botsBlockedByTeam: true } satisfies BlockedByTeam) : {})
    })
  }),
  defineMethod({
    name: 'settings.update',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: SettingsUpdate,
    handler: async (params, context): Promise<RpcResultByMethod['settings.update']> => {
      const { runtime } = context
      await assertSettingsWriteAllowed(params, context)
      const updated = await runtime.parts.commands.clientSettings.update(params)
      const isLocalCaller =
        (context.callerScope === undefined || context.callerScope.kind === 'owner') &&
        context.clientKind === undefined &&
        context.plugin === undefined &&
        context.pairedDeviceId === undefined
      return {
        settings: projectSettingsForCaller(updated.settings, context),
        ...(isLocalCaller &&
        typeof params.agentStatusHooksEnabled === 'boolean' &&
        updated.agentHookStatuses?.length
          ? ({ agentHookStatuses: updated.agentHookStatuses } satisfies UpdatedAgentHookStatuses)
          : {}),
        ...(botsBlockedByTeam() ? ({ botsBlockedByTeam: true } satisfies BlockedByTeam) : {})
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
    handler: (_params, ctx): RpcResultByMethod['settings.getTerminalQuickCommands'] => ({
      terminalQuickCommands: projectTerminalQuickCommandsForClient(
        ctx.runtime.parts.commands.clientSettings.getTerminalQuickCommands(),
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
    handler: (params, ctx): RpcResultByMethod['settings.updateTerminalQuickCommands'] => {
      assertTerminalQuickCommandMutationReadableForClient(
        ctx.runtime.parts.commands.clientSettings.getTerminalQuickCommands(),
        params.mutation,
        ctx
      )
      return {
        terminalQuickCommands: projectTerminalQuickCommandsForClient(
          ctx.runtime.parts.commands.clientSettings.updateTerminalQuickCommands(params.mutation),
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
    handler: (params, context): RpcResultByMethod['settings.updatePRBotAuthorOverride'] => ({
      settings: projectSettingsForCaller(
        context.runtime.parts.commands.clientSettings.updatePRBotAuthorOverride(params),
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
    handler: async (params, context) => {
      const { runtime } = context
      const mutation = withoutSendCheckedEffortPicks(params)
      if (mutation.type === 'apply-picks' && mutation.sessionId && mutation.picks.length) {
        // Picks in a bot's chats arrive here too; only one in the owner's Home Chat is saved on the bot.
        let bot = false
        if (runtime.parts.bots.records.enabled()) {
          const [{ keepSessionPicksOnBot }, { syncBotGroupSeats }] = await Promise.all([
            import('../../../../bots/chats/bot-session-option-picks'),
            import('../../../../bots/chats/bot-launch-sync')
          ])
          bot = await keepSessionPicksOnBot(
            runtime.parts.bots.records,
            mutation,
            (saved, previous) =>
              syncBotGroupSeats(
                runtime,
                saved.id,
                saved,
                previous,
                changeOriginOf(context, 'composer')
              )
          )
        }
        if (!bot && remembersInteractiveChatPicks(mutation.agent)) {
          runtime.parts.commands.clientSettings.updateNativeChatSessionOptions(mutation)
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
    handler: (_params, context): RpcResultByMethod['ui.get'] => ({
      ui: uiForCaller(context.runtime.parts.commands.getUIState(), context)
    })
  }),
  defineMethod({
    name: 'ui.set',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiUpdate,
    // Keep pairing-local keys in the strict schema for older clients, then strip them here instead of rejecting their whole payload.
    handler: async (params, context): Promise<RpcResultByMethod['ui.set']> => {
      if (params.trustedOrcaHooks !== undefined && (context.plugin || !isPersonCaller(context))) {
        throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
      }
      const ownPhoneFilter =
        isHostOwnPhone(context) && params.hideWorkspacesFromOtherDevices !== undefined
          ? { hideWorkspacesFromOtherDevices: params.hideWorkspacesFromOtherDevices }
          : {}
      // Why: the wire schema keeps workspaceHostScope a plain string for older clients; drop unknown scopes.
      const { workspaceHostScope, ...uiUpdates } = omitPairingLocalUiFields(params)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: keys match PersistedUIState (ui-state-schema-parity-checks.ts); wider wire values such as host-id lists are not narrowed here.
      const updates = {
        ...uiUpdates,
        ...(isWorkspaceHostScope(workspaceHostScope) ? { workspaceHostScope } : {}),
        ...ownPhoneFilter
      } as Partial<PersistedUIState>
      const persisted =
        updates.trustedOrcaHooks !== undefined
          ? await context.runtime.parts.commands.clientUi.updateWithHookTrust(updates)
          : context.runtime.parts.commands.updateUIState(updates)
      return { ui: uiForCaller(persisted, context) }
    }
  }),
  defineMethod({
    name: 'ui.mutateOrcaHookTrust',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: UiMutateOrcaHookTrust,
    handler: async (params, context): Promise<RpcResultByMethod['ui.mutateOrcaHookTrust']> => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can change orca.yaml hook trust.')
      }
      const persisted = await context.runtime.parts.commands.clientUi.mutateHookTrust(params)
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
      const next = { ...context.runtime.parts.commands.getUIState().notificationsMutedByWorktree }
      if (muted) {
        next[worktreeId] = true
      } else {
        delete next[worktreeId]
      }
      return {
        ui: uiForCaller(
          context.runtime.parts.commands.updateUIState({ notificationsMutedByWorktree: next }),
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
    handler: (params, context): RpcResultByMethod['ui.recordFeatureInteraction'] => ({
      ui: uiForCaller(context.runtime.parts.commands.recordFeatureInteraction(params), context)
    })
  })
]
