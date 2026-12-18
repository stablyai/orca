import { enterBotChat } from '../../../bots/bot-switch-journal'
import type {
  AgentSessionMutationEnvelope,
  AgentSessionMutationResult,
  AgentSessionTargetSelectionResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredTargetSelectionsEqual } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openForWrite } from './structured-agent-session-send-preparation'
import { setTargetSelectionPlan } from './structured-agent-session-mutation-plans'
import {
  filterSupportedSwitchOptions,
  providerDisplayName,
  queuedPickApprovalRefusal
} from './structured-agent-session-provider-handoff'
import { hostSupportsTargetAgent } from './structured-agent-session-provider-switch-commit'

export function resolveAdmittedTargetSelection(
  params: {
    targetSelection?: StructuredAgentSessionTargetSelection
    continuation?: true
    usageLimitContinuation?: unknown
    usageLimitContinuationOfTurnItemId?: string
    failedTurnContinuationOfTurnItemId?: string
  },
  record: { stagedTargetSelection?: StructuredAgentSessionTargetSelection } | null | undefined
): {
  targetSelection: StructuredAgentSessionTargetSelection | undefined
  inheritedFromStaged: boolean
} {
  // The composer echoes the public choice, without the host-only origin. A different choice
  // remains explicit and must keep the normal Home default synchronization.
  const staged = record?.stagedTargetSelection
  if (
    staged?.botChatOnly &&
    params.targetSelection &&
    structuredTargetSelectionsEqual(staged, { ...params.targetSelection, botChatOnly: true })
  ) {
    return { targetSelection: staged, inheritedFromStaged: false }
  }
  const inheritedFromStaged =
    params.targetSelection === undefined &&
    !params.continuation &&
    !params.usageLimitContinuation &&
    params.usageLimitContinuationOfTurnItemId === undefined &&
    params.failedTurnContinuationOfTurnItemId === undefined &&
    record?.stagedTargetSelection !== undefined
  return {
    targetSelection:
      params.targetSelection ?? (inheritedFromStaged ? record.stagedTargetSelection : undefined),
    inheritedFromStaged
  }
}

export function refuseUnsupportedTargetPick(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'agents' | 'adapter'>,
  record: NonNullable<
    ReturnType<StructuredAgentSessionMutationContext['deps']['store']['getRecord']>
  >,
  targetAgentId: StructuredAgentSessionTargetSelection['agent']
) {
  const approvalRefusal = queuedPickApprovalRefusal(targetAgentId, record)
  if (approvalRefusal) {
    return refuse(
      'agent_session_operation_invalid',
      { reason: 'pickDropsApprovals' },
      approvalRefusal
    )
  }
  if (!hostSupportsTargetAgent(deps, record, targetAgentId)) {
    const agent = isTuiAgent(record.provider) ? record.provider : undefined
    const targetAgent = isTuiAgent(targetAgentId) ? targetAgentId : undefined
    const agentName = tuiAgentDisplayName(record.provider) ?? providerDisplayName(record.provider)
    return refuse(
      'agent_session_operation_invalid',
      {
        reason: 'pickUnavailable',
        ...(agent ? { agent } : {}),
        ...(targetAgent ? { targetAgent } : {})
      },
      agentSessionFailureSentence(
        agentSessionFailureFact('agentSwitchFailed', {
          agentSwitch: { toAgent: targetAgentId, cause: 'unavailable' }
        }),
        'rejection',
        { agentName }
      )
    )
  }
  return null
}

export async function clearMatchingStagedTargetOnSwitchFailure(
  ctx: Pick<StructuredAgentSessionMutationContext, 'deps' | 'publishWorkChanged' | 'now'>,
  sessionId: string,
  record: { stagedTargetSelection?: StructuredAgentSessionTargetSelection },
  toAgent: string
): Promise<void> {
  if (record.stagedTargetSelection?.agent !== toAgent) {
    return
  }
  await ctx.deps.store.updateRecord(sessionId, {
    kind: 'staged-target-selection',
    targetSelection: null,
    onlyIfAgent: toAgent,
    now: ctx.now()
  })
  ctx.publishWorkChanged(sessionId)
}

export async function setStructuredAgentSessionTargetSelection(
  context: StructuredAgentSessionMutationContext,
  caller: StructuredAgentSessionCaller,
  params: {
    switchOwner?: string
    botChatOnly?: boolean
    acceptCurrent?: () => boolean
    envelope: AgentSessionMutationEnvelope
    targetSelection: StructuredAgentSessionTargetSelection | null
  }
): Promise<AgentSessionMutationResult<AgentSessionTargetSelectionResult>> {
  const plan = setTargetSelectionPlan(
    params,
    () => context.deps.store.getRecord(params.envelope.sessionId)?.stagedTargetSelection ?? null
  )
  return mutateStructuredAgentSession(
    context,
    caller,
    params.envelope,
    {
      ...plan,
      run: async (ctx) => {
        if (!(
          context.deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased()
        )) {
          return {
            ok: false as const,
            refusal: refuse(
              'structured_agent_session_unsupported',
              { reason: 'hostDisabled' },
              'In-chat agent switching is not enabled.'
            )
          }
        }
        const record = context.deps.store.getRecord(ctx.sessionId)
        if (!record) {
          return {
            ok: false as const,
            refusal: refuse(
              'agent_session_identity_required',
              { reason: 'recordMissing' },
              'Session not found.'
            )
          }
        }
        const leave = enterBotChat(context.deps.store, ctx.sessionId, params.switchOwner)
        try {
          if (!leave || (params.acceptCurrent && !params.acceptCurrent())) {
            return {
              ok: false as const,
              refusal: refuse(
                'agent_session_operation_invalid',
                { reason: 'pickUnavailable' },
                'The chat changed. Refresh before switching.'
              )
            }
          }
          const target = params.targetSelection
          if (target === null || target.agent === record.provider) {
            if (!record.stagedTargetSelection) {
              return { ok: true as const, value: { stagedTargetSelection: null } }
            }
            await context.deps.store.updateRecord(ctx.sessionId, {
              kind: 'staged-target-selection',
              targetSelection: null,
              // A bot-wide rollback only journals staged selections. It must
              // never create an independent override on the active provider.
              keepActiveProvider: params.botChatOnly && !params.switchOwner,
              now: ctx.now()
            })
            if (!params.switchOwner) {
              ctx.publish()
            }
            return { ok: true as const, value: { stagedTargetSelection: null } }
          }
          const pickRefusal = refuseUnsupportedTargetPick(context.deps, record, target.agent)
          if (pickRefusal) {
            return { ok: false as const, refusal: pickRefusal }
          }
          const filteredOptions = filterSupportedSwitchOptions(
            context.deps.agents,
            target.agent,
            target.options
          )
          const staged: StructuredAgentSessionTargetSelection = {
            agent: target.agent,
            ...(params.botChatOnly ? { botChatOnly: true } : {}),
            ...(filteredOptions ? { options: filteredOptions } : {}),
            ...(target.permissionMode ? { permissionMode: target.permissionMode } : {})
          }
          if (structuredTargetSelectionsEqual(record.stagedTargetSelection, staged)) {
            return { ok: true as const, value: { stagedTargetSelection: staged } }
          }
          await context.deps.store.updateRecord(ctx.sessionId, {
            kind: 'staged-target-selection',
            targetSelection: staged,
            now: ctx.now()
          })
          if (!params.switchOwner) {
            ctx.publish()
          }
          return { ok: true as const, value: { stagedTargetSelection: staged } }
        } finally {
          leave?.()
        }
      }
    },
    openForWrite(context, params.envelope)
  )
}
