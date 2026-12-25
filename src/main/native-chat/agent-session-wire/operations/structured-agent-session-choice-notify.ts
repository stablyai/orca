import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import * as ps from '../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { StructuredAgentSessionTargetSelection } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { runKeyedSerializedOperation } from '../../../../shared/concurrency/keyed-serialized-operations'
import type * as bo from '../../../telemetry/bot-outcomes'
import * as origin from '../../../runtime/rpc/callers/rpc-change-origin'
import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { confirmIdleStructuredAgentSessionOption } from '../options/structured-agent-session-idle-option'

export type ProviderSwitchSource = 'explicit' | 'default-follow' | 'model-relay'

export type ProviderSwitchedHook = ((
  record: AgentSessionRecord,
  previousProvider: StructuredAgentId,
  typedBy?: AgentJournalMessageItem['typedBy'],
  source?: ProviderSwitchSource
) => Promise<void> | void) & { isOwnerHomeSwitch?: bo.BotOwnerHomeSwitchCheck<AgentSessionRecord> }

export type SessionChoiceChangedHook = (
  record: AgentSessionRecord,
  kind: 'options' | 'target-selection',
  callerKey: string,
  caller?: Pick<StructuredAgentSessionCaller, 'callerKey' | 'typedBy' | 'isBotShareCaller'>
) => Promise<void> | void

type StagedTarget = ps.StructuredAgentSessionStagedTargetSelection

// Per-session ordered notification queue outside session serialization so observers acquiring bot
// locks never invert lock order with relay sync acquiring session locks.
const choiceNotifyQueues = new Map<string, Promise<void>>()

export function resolveAdmittedTargetSelection(
  params: {
    targetSelection?: StructuredAgentSessionTargetSelection
    body?: { command?: unknown; connectorClaim?: unknown }
    continuation?: true
    modelRelayContinuation?: true
    usageLimitContinuation?: unknown
    usageLimitContinuationOfTurnItemId?: string
    failedTurnContinuationOfTurnItemId?: string
  },
  record: { provider?: string; stagedTargetSelection?: StagedTarget } | null | undefined,
  openTaskCanNeedMessage?: () => boolean
): { targetSelection: StagedTarget | undefined; inheritedFromStaged: boolean } {
  // Trusted host relay continuations use their explicit backup target and preserve host provenance
  // without consulting or replacing any user/settings staged target.
  if (params.modelRelayContinuation && params.targetSelection) {
    return {
      targetSelection: {
        ...origin.stripTargetMeta(params.targetSelection),
        source: 'model-relay' as const
      },
      inheritedFromStaged: false
    }
  }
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

export function providerSwitchCommitSource(
  derived: boolean,
  admittedExternal: boolean,
  explicitTarget?: { source?: 'model-relay' }
): 'default-follow' | 'model-relay' | undefined {
  if (derived || admittedExternal) {
    return 'default-follow'
  }
  return explicitTarget?.source === 'model-relay' ? 'model-relay' : undefined
}

export function captureSessionChoiceSnapshot(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'onSessionChoiceChanged'>,
  sessionId: string,
  kind: 'options' | 'target-selection',
  changedKey?: string
): AgentSessionRecord | null {
  if (
    !deps.onSessionChoiceChanged ||
    (kind === 'options' && changedKey !== 'model' && changedKey !== 'effort')
  ) {
    return null
  }
  return deps.store.getRecord(sessionId) ?? null
}

/** Dispatches a captured choice snapshot after releasing session serialization, preserving per-session order. */
export async function dispatchSessionChoiceChanged(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'onSessionChoiceChanged'>,
  snapshot: AgentSessionRecord | null,
  kind: 'options' | 'target-selection',
  caller: Pick<StructuredAgentSessionCaller, 'callerKey' | 'typedBy' | 'isBotShareCaller'>
): Promise<void> {
  if (!snapshot || !deps.onSessionChoiceChanged) {
    return
  }
  const hook = deps.onSessionChoiceChanged
  await runKeyedSerializedOperation(choiceNotifyQueues, snapshot.sessionId, async () => {
    try {
      await hook(snapshot, kind, caller.callerKey, caller)
    } catch (error: unknown) {
      console.warn('[agent-session] onSessionChoiceChanged failed:', error)
    }
  })
}

export function noChoiceOptionOutcome(sessionId: string, noChoice: boolean) {
  return noChoice
    ? {
        settledOutcome: <T extends object>(value: T) => ({
          status: 'succeeded' as const,
          sessionId,
          optionResult: { version: 1 as const, ...value }
        })
      }
    : {}
}

export function applyOptionPickFollowUps(
  context: StructuredAgentSessionMutationContext,
  ctx: Parameters<typeof confirmIdleStructuredAgentSessionOption>[1],
  caller: StructuredAgentSessionCaller,
  params: { key: string; value: string },
  confirmIdle: typeof confirmIdleStructuredAgentSessionOption,
  applyPermission: (
    context: StructuredAgentSessionMutationContext,
    ctx: Parameters<typeof confirmIdleStructuredAgentSessionOption>[1]
  ) => void,
  permissionKey: string,
  suppressChoiceNotify = false
): AgentSessionRecord | null {
  if (params.key === 'model' && params.value) {
    context.deps.adapter.noteModelPick?.({ sessionId: ctx.sessionId, fence: ctx.fence })
  }
  const snapshot = suppressChoiceNotify
    ? null
    : captureSessionChoiceSnapshot(context.deps, ctx.sessionId, 'options', params.key)
  if (params.key === permissionKey) {
    applyPermission(context, ctx)
    context.deps.onPermissionPicked?.(ctx.sessionId, caller.callerKey)
    return snapshot
  }
  const confirming = confirmIdle(context, ctx, params)
  context.trackProviderOperation?.(confirming)
  void confirming.catch((error) => {
    ctx.logger.warn('confirming idle session metadata failed', {
      scope: 'idle-option',
      sessionId: ctx.sessionId,
      error
    })
  })
  return snapshot
}
