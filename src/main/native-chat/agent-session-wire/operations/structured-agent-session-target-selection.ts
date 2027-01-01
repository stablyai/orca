import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type * as wire from '../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { isAgentSessionProviderSwitchReleased } from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import * as recOpts from '../../../runtime/agent-session/records/agent-session-record-options'
import { getActiveRpcCaller } from '../../../runtime/rpc/callers/active-call'
import * as origin from '../../../runtime/rpc/callers/rpc-change-origin'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { tuiAgentDisplayName } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureSentence } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import type { AgentSessionJournal } from '../../agent-session-journal/store/journal-store'
import type * as hostTypes from '../host/structured-agent-session-host-types'
import { readHostStructuredAgentSessionWork } from '../observations/structured-agent-session-read-work'
import {
  mutateStructuredAgentSession,
  type StructuredAgentSessionMutationContext
} from './structured-agent-session-mutation-context'
import { openForWrite } from './structured-agent-session-send-preparation'
import { setTargetSelectionPlan } from './structured-agent-session-mutation-plans'
import {
  filterSupportedSwitchOptions,
  hasConversationHistorySinceClear,
  providerDisplayName,
  queuedPickApprovalRefusal,
  resolveSwitchModelDisplayLabel
} from './structured-agent-session-provider-handoff'
import { hostSupportsTargetAgent } from './structured-agent-session-provider-switch-commit'

type StageOpts = {
  now?: () => number
  publish?: () => void
  botSync?: true
  isCurrent?: () => boolean
  typedBy?: AgentJournalTypedBy
  confirmedHomeSwitch?: true
}

type StagedTarget = ps.StructuredAgentSessionStagedTargetSelection

export function resolveAdmittedTargetSelection(
  params: {
    targetSelection?: StructuredAgentSessionTargetSelection
    body?: { command?: unknown; connectorClaim?: unknown }
    continuation?: true
    usageLimitContinuation?: unknown
    usageLimitContinuationOfTurnItemId?: string
    failedTurnContinuationOfTurnItemId?: string
  },
  record: { provider?: string; stagedTargetSelection?: StagedTarget } | null | undefined,
  openTaskCanNeedMessage?: () => boolean
): { targetSelection: StagedTarget | undefined; inheritedFromStaged: boolean } {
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
    params.body?.command === undefined &&
    params.body?.connectorClaim === undefined &&
    staged !== undefined &&
    // Waiting for the open task to end before switching would keep its own message from it.
    !(staged.agent !== record?.provider && openTaskCanNeedMessage?.())
  const base =
    incoming ?? (inheritedFromStaged && staged ? origin.stripTargetMeta(staged) : undefined)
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
  const approvalRefusal = queuedPickApprovalRefusal(deps.agents, targetAgentId, record)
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

function confirmedHomePick(
  deps: StructuredAgentSessionMutationContext['deps'],
  record: AgentSessionRecord,
  { agent, changedBy }: StagedTarget,
  opts?: StageOpts
): string | undefined {
  if (changedBy?.via !== 'composer' || !opts?.typedBy) {
    return
  }
  const key = deps.onProviderSwitched?.ownerHomeSwitchKey?.(record, agent, opts.typedBy)
  // An effort or model edit can keep a confirmation, never renew it.
  return opts.confirmedHomeSwitch ||
    (record.stagedTargetSelection?.agent === agent && record.confirmedHomeKey === key)
    ? key
    : undefined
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
  const commit = async (ts: Staged, dismissedAt?: number | null, confirmedHomeKey?: string) => {
    if (opts?.isCurrent?.() === false) {
      return ok(rec.stagedTargetSelection ?? null)
    }
    await deps.store.updateRecord(sessionId, {
      kind: 'staged-target-selection',
      targetSelection: ts,
      confirmedHomeKey,
      dismissedAt,
      now
    })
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
  const clearOverride =
    opts?.botSync && (rec.defaultSwitchDismissedAt !== undefined || !!rec.confirmedHomeKey)
  if (opts?.botSync && ex && !ps.isExternalStagedTarget(ex)) {
    return clearOverride ? commit(ex, null) : ok(ex)
  }
  if (target === null || target.agent === rec.provider) {
    const botDim = clearOverride ? null : undefined
    const dim = opts?.botSync ? botDim : ps.isExternalStagedTarget(ex) ? now : undefined
    return !ex && dim === undefined ? ok(null) : commit(null, dim)
  }
  const refusal = refuseUnsupportedTargetPick(deps, rec, target.agent)
  if (refusal) {
    if (opts?.botSync && (ex || clearOverride)) {
      await commit(null, null)
    }
    return fail(refusal)
  }
  const options = filterSupportedSwitchOptions(deps.agents, target.agent, target.options)
  const modelLabel = await resolveSwitchModelDisplayLabel(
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
    ...(modelLabel && { modelLabel }),
    ...(changedBy && { changedBy })
  }
  const confirmedHomeKey = confirmedHomePick(deps, rec, staged, opts)
  const same =
    ex !== undefined &&
    rec.confirmedHomeKey === confirmedHomeKey &&
    ps.structuredTargetSelectionsEqual(ex, staged) &&
    ex.modelLabel === staged.modelLabel &&
    ps.agentSessionChangeOriginsEqual(ex.changedBy, staged.changedBy, false)
  return same && !clearOverride
    ? ok(ex)
    : commit(staged, opts?.botSync ? null : undefined, confirmedHomeKey)
}

export async function stageBotLaunchTargets(
  ctx: StructuredAgentSessionMutationContext & { publishRecordNotes: (id: string) => void },
  targets: readonly recOpts.LaunchOptionsStageTarget[] | undefined,
  changedBy?: ps.AgentSessionChangeOrigin,
  isCurrent?: () => boolean,
  onFailure?: () => void
): Promise<void> {
  const warn = (m: string, sessionId: string, error: unknown) => {
    onFailure?.()
    ctx.deps.logger.warn(m, { scope: 'bot-launch-sync', sessionId, error })
  }
  for (const e of targets ?? []) {
    const o = {
      isCurrent,
      publish: () => ctx.publishRecordNotes(e.sessionId),
      botSync: true as const
    }
    await ctx
      .serialize(e.sessionId, async () => {
        if (
          isCurrent?.() === false ||
          ctx.deps.store.getRecord(e.sessionId)?.confirmedHomeKey !== e.expectedHomeKey
        ) {
          return
        }
        const res = await stageTargetOnRecord(ctx, e.sessionId, e.targetSelection, changedBy, o)
        if (!res.ok) {
          warn('staging bot target refused', e.sessionId, res.refusal)
        }
      })
      .catch((err: unknown) => warn('staging bot target failed', e.sessionId, err))
  }
}

type FlushHost = Pick<StructuredAgentSessionMutationContext, 'sessions'> & {
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'now'>
  clientDelivery: { subscribers: { publish: (id: string, j: AgentSessionJournal) => void } }
}

export async function flushPendingModelChange(
  host: FlushHost,
  sessionId: string,
  session: hostTypes.StructuredAgentSessionHostSession,
  initial: AgentSessionRecord
): Promise<void> {
  const work = { store: host.deps.store, sessions: host.sessions }
  let cur: AgentSessionRecord | null | undefined = initial
  let published = false
  try {
    for (let i = 0; i < 3 && cur; i += 1) {
      const p = cur.pendingModelChange
      const { claimStatus, ownerProcess, runtimeFence: fence } = cur.lease
      const okL = claimStatus === 'live' || (claimStatus === 'released' && ownerProcess === null)
      const st =
        p && okL
          ? (await readHostStructuredAgentSessionWork(work, sessionId, { kind: 'state' })).state
          : null
      if (!p || !st || st.activeTurn !== null) {
        return
      }
      const curOpts = cur.options ?? {}
      const has = await hasConversationHistorySinceClear(session.journal, fence)
      const now = Math.max(host.deps.now?.() ?? Date.now(), cur.updatedAt + 1)
      const guard = { expectedUpdatedAt: cur.updatedAt, expectedOptions: curOpts }
      const opts = { sessionId, fence, options: curOpts, pendingModelChange: null, now, ...guard }
      const saved = await host.deps.store.replaceSessionOptions(opts)
      const cleared =
        saved?.updatedAt === now &&
        !saved.pendingModelChange &&
        recOpts.shallowOptionsEqual(saved.options ?? {}, curOpts)
      if (!cleared) {
        cur = saved?.pendingModelChange ? (host.deps.store.getRecord(sessionId) ?? saved) : null
        continue
      }
      const clientMessageId = ps.modelSwitchDividerItemId(fence, p)
      const id = { provider: 'orca' as const, clientMessageId }
      if (has && !(await session.journal.reads.itemBody(agentJournalItemKey(id)))) {
        const body = recOpts.modelSwitchStatusBody(cur.provider, p)
        await session.journal.appendItem(id, body, { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE })
        published = true
      }
      return
    }
  } finally {
    if (published) {
      host.clientDelivery.subscribers.publish(sessionId, session.journal)
    }
  }
}

export async function setStructuredAgentSessionTargetSelection(
  context: StructuredAgentSessionMutationContext,
  caller: hostTypes.StructuredAgentSessionCaller,
  params: {
    envelope: wire.AgentSessionMutationEnvelope
    targetSelection: (StructuredAgentSessionTargetSelection & { confirmedHomeSwitch?: true }) | null
    typedBy?: AgentJournalTypedBy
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
        const by = origin.changeOriginOf({ caller: getActiveRpcCaller() }, 'composer', {
          now: ctx.now()
        })
        const clean = params.targetSelection ? origin.stripTargetMeta(params.targetSelection) : null
        return stageTargetOnRecord(context, ctx.sessionId, clean, by, {
          now: ctx.now,
          publish: ctx.publish,
          typedBy: params.typedBy,
          confirmedHomeSwitch:
            caller.userClient === 'desktop'
              ? params.targetSelection?.confirmedHomeSwitch
              : undefined
        })
      }
    },
    openForWrite(context, params.envelope)
  )
}
