import {
  IN_PROCESS_OPTIONS_READER,
  type StructuredAgentSessionOptionsReader
} from './structured-agent-session-resting-options'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import {
  isAgentSessionRefusalError,
  refuse
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionOptionResult } from '../../../../shared/agent-session/agent-session-wire'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  savableChatPermissionModes,
  structuredAgentPermissionModes
} from '../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type {
  AgentSessionTurnContext,
  TurnOutcome
} from '../operations/structured-agent-session-turns'
import { isAgentSessionInteractionMode } from '../../../../shared/agent-session/options/permissions/agent-session-interaction-mode'
import { structuredAgentSessionPickReply } from './structured-agent-session-pick-reply'
import { AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID } from '#shared/agent-session/options/selection/agent-default-model-consent'
import {
  grantAgentDefaultModelConsent,
  keepAgentDefaultModelConsentFor
} from './agent-default-model-consents'
import { queuedPickApprovalRefusal } from '../operations/structured-agent-session-provider-handoff'

function acceptsOptionPick(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  provider: string,
  key: string,
  value: string,
  permissions?: ReturnType<typeof structuredAgentPermissionModes>
): boolean {
  const definition = agents.definition(provider)
  const permissionSupport =
    permissions ?? structuredAgentPermissionModes(provider, definition?.permissionModes)
  return key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID
    ? definition !== null &&
        permissionSupport !== null &&
        (value === 'own' || permissionSupport.modes.some((mode) => mode === value))
    : definition?.restingOptions.acceptsKey(key) === true &&
        (key !== 'interactionMode' || isAgentSessionInteractionMode(value))
}

/** A launch that asks for Full access while a team blocks it still starts: it is saved, and runs as Ask. */
export function structuredAgentSessionOptionOverridesRefusal(
  agents: Pick<StructuredAgentRegistry, 'definition'>,
  provider: string,
  options: Readonly<Record<string, string>>
) {
  const definition = agents.definition(provider)
  const savablePermissions = savableChatPermissionModes(provider, definition?.permissionModes)
  const key = Object.keys(options).find(
    (key) => !acceptsOptionPick(agents, provider, key, options[key] ?? '', savablePermissions)
  )
  return key === undefined
    ? null
    : refuse(
        'agent_session_operation_invalid',
        { reason: 'optionRejected' },
        `${provider} has no session option named ${key}`
      )
}

/** Records literal picks for registered keys; the native control owns value acceptance. */
export async function recordStructuredAgentSessionOptionIntent(
  { deps, startFlights }: Pick<StructuredAgentSessionMutationContext, 'deps' | 'startFlights'>,
  ctx: Pick<AgentSessionTurnContext, 'sessionId' | 'fence' | 'journal' | 'publish' | 'now'>,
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
  if (input.key === AGENT_DEFAULT_MODEL_CONSENT_OPTION_ID) {
    grantAgentDefaultModelConsent(sessionId, input.value)
    return {
      ok: true,
      value: { key: input.key, value: input.value, options: { ...record.options } }
    }
  }
  if (input.key === 'model') {
    keepAgentDefaultModelConsentFor(sessionId, input.value)
  }
  if (!reader.readsWithoutModel && input.key === 'model' && input.value === '') {
    return { ok: true, value: { key: input.key, value: input.value, options: {} } }
  }
  let options: Readonly<Record<string, string>>
  if (input.key === AGENT_CHAT_PERMISSION_MODE_OPTION_ID) {
    if (
      input.value === 'auto' &&
      deps.adapter.permissionModePickRefused?.(sessionId, 'auto') === true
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
      queuedPickApprovalRefusal(deps.agents, record.stagedTargetSelection.agent, {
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
    // Send admission captures the model before the startup reservation reaches the record store.
    const startupPending =
      input.key === 'model' &&
      record.provider === 'codex' &&
      record.providerHandleChain.length === 0 &&
      record.lease.claimStatus === 'released' &&
      (startFlights.get(sessionId) !== undefined ||
        (await ctx.journal.reads.input({ kind: 'first-queued' })).submission !== undefined)
    const picked = {
      sessionId,
      fence,
      key: input.key,
      value: input.value,
      models: undefined,
      startupPending,
      now: ctx.now()
    }
    try {
      options =
        (await deps.store.updateRecord(sessionId, { kind: 'pick-option', args: picked })).options ??
        {}
    } catch (error) {
      if (
        isAgentSessionRefusalError(error) &&
        error.refusal.code === 'agent_session_operation_invalid'
      ) {
        return { ok: false, refusal: error.refusal }
      }
      throw error
    }
  }
  ctx.publish()
  return {
    ok: true,
    value: {
      key: input.key,
      value: input.value,
      options:
        deps.adapter.projectOptions?.(sessionId, options)?.options ??
        structuredAgentSessionPickReply(options, undefined)
    }
  }
}
