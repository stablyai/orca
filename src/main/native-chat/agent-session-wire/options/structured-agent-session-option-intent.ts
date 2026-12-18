import {
  IN_PROCESS_OPTIONS_READER,
  type StructuredAgentSessionOptionsReader
} from './structured-agent-session-resting-options'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionResult } from '../../../../shared/agent-session/agent-session-wire'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  AGENT_PROFILE_OPTION_ID,
  isAgentProfileName,
  supportsAgentProfileChat
} from '../../../../shared/agent-launch/profiles/agent-profiles'
import { agentChatPermissionModes } from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type {
  AgentSessionTurnContext,
  TurnOutcome
} from '../operations/structured-agent-session-turns'
import { isAgentSessionInteractionMode } from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import {
  type savedAgentSessionCatalogModels,
  structuredAgentSessionPickReply
} from './structured-agent-session-pick-reply'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'
import {
  CODEX_PROFILE_HOME_BINDING_OPTION_ID,
  codexProfileInvalidMessage
} from '../../../../shared/agent-launch/startup/codex-profile'
import { queuedPickApprovalRefusal } from '../operations/structured-agent-session-provider-handoff'

function acceptsOptionPick(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  provider: string,
  key: string,
  value: string
): boolean {
  const definition = agents.definition(provider)
  return key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    ? definition !== null &&
        agentChatPermissionModes(provider) !== null &&
        (value === 'own' ||
          agentChatPermissionModes(provider)?.modes.some((mode) => mode === value) === true)
    : definition?.restingOptions.acceptsKey(key) === true &&
        (key !== 'interactionMode' || isAgentSessionInteractionMode(value))
}

export function structuredAgentSessionOptionOverridesRefusal(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  provider: string,
  options: Readonly<Record<string, string>>
) {
  const key = Object.keys(options).find(
    (key) => !acceptsOptionPick(agents, provider, key, options[key] ?? '')
  )
  return key === undefined
    ? null
    : refuse(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        `${provider} has no session option named ${key}`
      )
}

/** A chat's create options: its turn options, plus the launch-only profile for agents whose chat
 * starts on one. A later option pick can never change it. */
export function structuredAgentSessionCreateOptionsRefusal(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  provider: string,
  options: Readonly<Record<string, string>>
) {
  const {
    [AGENT_PROFILE_OPTION_ID]: profile,
    [CODEX_PROFILE_HOME_BINDING_OPTION_ID]: binding,
    ...turnOptions
  } = options
  if (profile === undefined || !supportsAgentProfileChat(provider)) {
    return structuredAgentSessionOptionOverridesRefusal(agents, provider, options)
  }
  if (!isAgentProfileName(provider, profile)) {
    return refuse(
      'agent_session_operation_invalid',
      { reason: 'optionRejected' },
      provider === 'codex'
        ? codexProfileInvalidMessage(profile)
        : `${provider} profile "${profile}" is not a valid profile name`
    )
  }
  if (binding !== undefined && !/^[a-f0-9]{64}$/.test(binding)) {
    return refuse(
      'agent_session_operation_invalid',
      { reason: 'optionRejected' },
      `${provider} has no session option named ${CODEX_PROFILE_HOME_BINDING_OPTION_ID}`
    )
  }
  return structuredAgentSessionOptionOverridesRefusal(agents, provider, turnOptions)
}

/** Records literal picks for registered keys; the native control owns value acceptance. */
export async function recordStructuredAgentSessionOptionIntent(
  deps: {
    store: Pick<AgentSessionRecordStore, 'getRecord' | 'replaceSessionOptions' | 'updateRecord'>
    agents: Pick<StructuredAgentRegistry, 'definition'>
    adapter?: Pick<StructuredAgentSessionAdapter, 'projectOptions' | 'permissionModePickRefused'>
  } & Parameters<typeof savedAgentSessionCatalogModels>[0],
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'fence' | 'publish' | 'now'>,
  input: {
    envelope?: { expectedRuntimeFence?: number | null }
    key: string
    value: string
  },
  reader: StructuredAgentSessionOptionsReader = IN_PROCESS_OPTIONS_READER
): Promise<TurnOutcome<AgentSessionOptionResult>> {
  const { sessionId, fence } = ctx
  const record = deps.store.getRecord(sessionId)
  if (
    record?.providerSwitchedAtFence !== undefined &&
    input.envelope?.expectedRuntimeFence !== undefined &&
    input.envelope.expectedRuntimeFence !== null &&
    input.envelope.expectedRuntimeFence < record.providerSwitchedAtFence
  ) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_checkpoint_stale',
        { reason: 'fenceStale', currentFence: record.lease.runtimeFence },
        'The chat switched agents; pick an option for the current agent.'
      )
    }
  }
  if (!record || !acceptsOptionPick(deps.agents, record.provider, input.key, input.value)) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        `${record?.provider ?? 'This session'} has no session option named ${input.key}`
      )
    }
  }
  if (!reader.readsWithoutModel && input.key === 'model' && input.value === '') {
    return { ok: true, value: { key: input.key, value: input.value, options: {} } }
  }
  let options: Readonly<Record<string, string>>
  if (input.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
    if (
      input.value === 'auto' &&
      deps.adapter?.permissionModePickRefused?.(sessionId, 'auto') === true
    ) {
      const agentName = tuiAgentDisplayName(record.provider) ?? record.provider
      return {
        ok: false,
        refusal: refuse(
          'agent_session_operation_invalid',
          {
            reason: 'autoPermissionUnavailable',
            ...(isTuiAgent(record.provider) ? { agent: record.provider } : {})
          },
          agentSessionFailureSentence(
            agentSessionFailureFact('autoPermissionUnavailable'),
            'rejection',
            { agentName }
          )
        )
      }
    }
    const permissionMode = input.value
    await deps.store.replaceSessionOptions({ sessionId, fence, permissionMode, now: ctx.now() })
    if (
      record.stagedTargetSelection &&
      queuedPickApprovalRefusal(record.stagedTargetSelection.agent, {
        provider: record.provider,
        permissionMode
      })
    ) {
      await deps.store.updateRecord(sessionId, {
        kind: 'staged-target-selection',
        targetSelection: null,
        onlyIfAgent: record.stagedTargetSelection.agent,
        now: ctx.now()
      })
    }
    // Preserve the wire’s permission mode within options.
    options = { ...record.options, [input.key]: input.value }
  } else {
    const picked = { sessionId, fence, ...input, models: undefined, now: ctx.now() }
    options =
      (await deps.store.updateRecord(picked.sessionId, { kind: 'pick-option', args: picked }))
        .options ?? {}
  }
  ctx.publish()
  return {
    ok: true,
    value: {
      ...input,
      options:
        deps.adapter?.projectOptions?.(sessionId, options)?.options ??
        structuredAgentSessionPickReply(options, undefined)
    }
  }
}
