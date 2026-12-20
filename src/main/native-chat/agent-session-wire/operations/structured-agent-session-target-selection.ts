import { enterBotChat } from '../../../bots/bot-switch-journal'
import type * as wire from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type * as recOpts from '../../../runtime/agent-session/records/agent-session-record-options'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import * as origin from '../../../runtime/rpc/callers/rpc-change-origin'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type * as hostTypes from '../host/structured-agent-session-host-types'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openForWrite } from './structured-agent-session-send-preparation'
import { setTargetSelectionPlan } from './structured-agent-session-mutation-plans'
import {
  filterSupportedSwitchOptions,
  providerDisplayName,
  queuedPickApprovalRefusal,
  resolveSwitchModelDisplayLabel
} from './structured-agent-session-provider-handoff'
import { hostSupportsTargetAgent } from './structured-agent-session-provider-switch-commit'

export { flushPendingModelChange } from './structured-agent-session-model-change-flush'

type Fleet = { switchOwner?: string; botChatOnly?: boolean; acceptCurrent?: () => boolean }
type StageOpts = Fleet & { now?: () => number; publish?: () => void; botSync?: true }

export function resolveAdmittedTargetSelection(
  params: {
    targetSelection?: StructuredAgentSessionTargetSelection
    continuation?: true
    usageLimitContinuation?: unknown
    usageLimitContinuationOfTurnItemId?: string
    failedTurnContinuationOfTurnItemId?: string
  },
  record:
    | { stagedTargetSelection?: ps.StructuredAgentSessionStagedTargetSelection }
    | null
    | undefined
): {
  targetSelection: ps.StructuredAgentSessionStagedTargetSelection | undefined
  inheritedFromStaged: boolean
} {
  const incoming = params.targetSelection
    ? origin.stripTargetMeta(params.targetSelection)
    : undefined
  const staged = record?.stagedTargetSelection
  const extStaged = staged && ps.isExternalStagedTarget(staged) ? staged : undefined
  const inheritedFromStaged =
    incoming === undefined &&
    !params.continuation &&
    !params.usageLimitContinuation &&
    params.usageLimitContinuationOfTurnItemId === undefined &&
    params.failedTurnContinuationOfTurnItemId === undefined &&
    staged !== undefined
  const base =
    incoming ?? (inheritedFromStaged && staged ? origin.stripTargetMeta(staged) : undefined)
  if (
    staged?.botChatOnly &&
    base &&
    ps.structuredTargetSelectionsEqual(staged, { ...base, botChatOnly: true })
  ) {
    return { targetSelection: staged, inheritedFromStaged }
  }
  const targetSelection = base ? (extStaged ? { ...extStaged } : base) : undefined
  return { targetSelection, inheritedFromStaged }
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

export async function stageTargetOnRecord(
  ctx: StructuredAgentSessionMutationContext,
  sessionId: string,
  target: StructuredAgentSessionTargetSelection | null,
  changedBy?: ps.AgentSessionChangeOrigin,
  opts?: StageOpts
) {
  const { deps } = ctx
  type Staged = ps.StructuredAgentSessionStagedTargetSelection | null
  const ok = (stagedTargetSelection: Staged) => ({
    ok: true as const,
    value: { stagedTargetSelection }
  })
  const fail = (refusal: ReturnType<typeof refuse>) => ({ ok: false as const, refusal })
  const rec = deps.store.getRecord(sessionId)
  if (!(deps.isProviderSwitchReleased?.() ?? isAgentSessionProviderSwitchReleased())) {
    const m = 'In-chat agent switching is not enabled.'
    return fail(refuse('structured_agent_session_unsupported', { reason: 'hostDisabled' }, m))
  }
  if (!rec) {
    return fail(
      refuse('agent_session_identity_required', { reason: 'recordMissing' }, 'Session not found.')
    )
  }
  const now = (opts?.now ?? ctx.now)()
  const commit = async (ts: Staged, dismissedAt?: number | null) => {
    const dim = dismissedAt !== undefined ? { dismissedAt } : {}
    const cmd = { kind: 'staged-target-selection' as const, targetSelection: ts, ...dim, now }
    await deps.store.updateRecord(
      sessionId,
      { ...cmd, keepActiveProvider: opts?.botChatOnly && !opts.switchOwner },
      () => {
        if (opts?.acceptCurrent && !opts.acceptCurrent()) {
          throw new Error('Chat changed before staging')
        }
      }
    )
    if (opts?.switchOwner) {
      return ok(ts)
    }
    const s = opts?.publish ? null : ctx.sessions.get(sessionId)
    if (opts?.publish) {
      opts.publish()
    } else if (s) {
      ctx.publish(sessionId, s.journal)
    } else {
      ctx.publishWorkChanged(sessionId)
    }
    return ok(ts)
  }
  const ex = rec.stagedTargetSelection
  const clearDim = opts?.botSync && rec.defaultSwitchDismissedAt !== undefined
  if (opts?.botSync && ex && !ps.isExternalStagedTarget(ex)) {
    return clearDim ? commit(ex, null) : ok(ex)
  }
  if (target === null || target.agent === rec.provider) {
    const botDim = clearDim ? null : undefined
    const dim = opts?.switchOwner
      ? undefined
      : opts?.botSync
        ? botDim
        : ps.isExternalStagedTarget(ex)
          ? now
          : undefined
    return !ex && dim === undefined ? ok(null) : commit(null, dim)
  }
  const refusal = refuseUnsupportedTargetPick(deps, rec, target.agent)
  if (refusal) {
    if (opts?.botSync && (ex || clearDim)) {
      await commit(null, null)
    }
    return fail(refusal)
  }
  const options = filterSupportedSwitchOptions(deps.agents, target.agent, target.options)
  const modelLabel = opts?.switchOwner
    ? undefined
    : await resolveSwitchModelDisplayLabel(
        deps,
        target.agent,
        options?.model,
        undefined,
        rec.launchDirectory
      )
  const staged: ps.StructuredAgentSessionStagedTargetSelection = {
    agent: target.agent,
    ...(options && { options }),
    ...(target.permissionMode && { permissionMode: target.permissionMode }),
    ...(opts?.botChatOnly && { botChatOnly: true as const }),
    ...(modelLabel && { modelLabel }),
    ...(changedBy && { changedBy })
  }
  const same =
    ex !== undefined &&
    ps.structuredTargetSelectionsEqual(ex, staged) &&
    ex.modelLabel === staged.modelLabel &&
    ps.agentSessionChangeOriginsEqual(ex.changedBy, staged.changedBy, false)
  return same && !clearDim ? ok(ex) : commit(staged, opts?.botSync ? null : undefined)
}

export async function stageBotLaunchTargets(
  ctx: StructuredAgentSessionMutationContext & { publishRecordNotes: (id: string) => void },
  targets: readonly recOpts.LaunchOptionsStageTarget[] | undefined,
  changedBy?: ps.AgentSessionChangeOrigin
): Promise<void> {
  const warn = (m: string, sessionId: string, error: unknown) =>
    ctx.deps.logger.warn(m, { scope: 'bot-launch-sync', sessionId, error })
  for (const e of targets ?? []) {
    const o = { publish: () => ctx.publishRecordNotes(e.sessionId), botSync: true as const }
    await ctx
      .serialize(e.sessionId, async () => {
        const res = await stageTargetOnRecord(ctx, e.sessionId, e.targetSelection, changedBy, o)
        if (!res.ok) {
          warn('staging bot target refused', e.sessionId, res.refusal)
        }
      })
      .catch((err: unknown) => warn('staging bot target failed', e.sessionId, err))
  }
}

export async function setStructuredAgentSessionTargetSelection(
  context: StructuredAgentSessionMutationContext,
  caller: hostTypes.StructuredAgentSessionCaller,
  params: Fleet & {
    envelope: wire.AgentSessionMutationEnvelope
    targetSelection: StructuredAgentSessionTargetSelection | null
  }
): Promise<wire.AgentSessionMutationResult<wire.AgentSessionTargetSelectionResult>> {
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
        const active = getActiveRpcCaller()
        const by = origin.changeOriginOf({ caller: active }, 'composer', { now: ctx.now() })
        const clean = params.targetSelection ? origin.stripTargetMeta(params.targetSelection) : null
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
          const { switchOwner, acceptCurrent, botChatOnly } = params
          const o = { now: ctx.now, publish: ctx.publish, switchOwner, acceptCurrent, botChatOnly }
          return await stageTargetOnRecord(
            context,
            ctx.sessionId,
            clean,
            switchOwner ? undefined : by,
            o
          )
        } finally {
          leave?.()
        }
      }
    },
    openForWrite(context, params.envelope)
  )
}
