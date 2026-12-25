import type { StructuredAgentSessionCaller } from '../host/structured-agent-session-host-types'
import type { StructuredAgentSessionMutationContext } from './structured-agent-session-mutation-context'
import type { confirmIdleStructuredAgentSessionOption } from '../options/structured-agent-session-idle-option'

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

export async function runTargetSelectionAndNotify<T extends { ok: boolean }>(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'onSessionChoiceChanged'>,
  sessionId: string,
  callerKey: string,
  run: () => Promise<T>
): Promise<T> {
  const res = await run()
  if (res.ok) {
    await notifySessionChoiceChanged(deps, sessionId, 'target-selection', callerKey)
  }
  return res
}

export async function notifySessionChoiceChanged(
  deps: Pick<StructuredAgentSessionMutationContext['deps'], 'store' | 'onSessionChoiceChanged'>,
  sessionId: string,
  kind: 'options' | 'target-selection',
  callerKey: string,
  changedKey?: string
): Promise<void> {
  if (
    !deps.onSessionChoiceChanged ||
    (kind === 'options' && changedKey !== 'model' && changedKey !== 'effort')
  ) {
    return
  }
  const updated = deps.store.getRecord(sessionId)
  if (!updated) {
    return
  }
  try {
    await deps.onSessionChoiceChanged(updated, kind, callerKey)
  } catch (error: unknown) {
    console.warn('[agent-session] onSessionChoiceChanged failed:', error)
  }
}

export async function applyOptionPickFollowUps(
  context: StructuredAgentSessionMutationContext,
  ctx: Parameters<typeof confirmIdleStructuredAgentSessionOption>[1],
  caller: StructuredAgentSessionCaller,
  params: { key: string; value: string },
  confirmIdle: typeof confirmIdleStructuredAgentSessionOption,
  applyPermission: (
    context: StructuredAgentSessionMutationContext,
    ctx: Parameters<typeof confirmIdleStructuredAgentSessionOption>[1]
  ) => void,
  permissionKey: string
): Promise<void> {
  if (params.key === 'model' && params.value) {
    context.deps.adapter.noteModelPick?.({ sessionId: ctx.sessionId, fence: ctx.fence })
  }
  await notifySessionChoiceChanged(
    context.deps,
    ctx.sessionId,
    'options',
    caller.callerKey,
    params.key
  )
  if (params.key === permissionKey) {
    applyPermission(context, ctx)
    context.deps.onPermissionPicked?.(ctx.sessionId, caller.callerKey)
    return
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
}
