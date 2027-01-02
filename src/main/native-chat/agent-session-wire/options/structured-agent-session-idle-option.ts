import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'
import { notePickedSessionLaunchOption } from './structured-agent-session-launch-reset'
import { isAgentSessionOptionRejectedError } from './structured-agent-session-option-error'

/** Restore only a definitively refused GJC model, never a withdrawn write or a newer pick. */
async function restoreRejectedGjcModel(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  rejected: string,
  ownsPick: () => boolean
): Promise<void> {
  const { sessionId, fence } = ctx
  const { store, adapter } = context.deps
  const model = (await adapter.readOptions?.({ sessionId, fence }))?.current.model
  if (!model || model === rejected) {
    return
  }
  await context.serialize(sessionId, async () => {
    const record = store.getRecord(sessionId)
    if (
      !ownsPick() ||
      record?.options?.model !== rejected ||
      record.lease.runtimeFence !== fence ||
      record.lease.claimStatus !== 'live'
    ) {
      return
    }
    await store.updateRecord(sessionId, {
      kind: 'pick-option',
      args: { sessionId, fence, key: 'model', value: model, models: undefined, now: ctx.now() }
    })
    ctx.publish()
  })
}

/** Reserve under admission; provider work and its readback never hold that lane. */
export async function confirmIdleStructuredAgentSessionOption(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  input: { key: string; value: string }
): Promise<void> {
  const { sessionId, fence } = ctx
  const { adapter, store } = context.deps
  const session = context.sessions.get(sessionId)
  if (input.value) {
    notePickedSessionLaunchOption(session, input.key)
  }
  const child = session?.child
  const sessionEligible = async (): Promise<boolean> => {
    const record = store.getRecord(sessionId)
    const work = await contextStructuredAgentSessionCurrentWork(ctx)
    const reopen = await ctx.journal.reads.queue({
      kind: 'reopen-mark',
      facts: ctx.journal.queuedMessages.facts()
    })
    return !!(
      child &&
      context.sessions.get(sessionId)?.child === child &&
      child.phase === 'ready' &&
      !child.close &&
      child.fence === fence &&
      record?.lease.claimStatus === 'live' &&
      record.lease.runtimeFence === fence &&
      !structuredAgentSessionSendBlock(record) &&
      !work.working() &&
      !work.hasActionablePrompt() &&
      !context.childWorkOpen(sessionId) &&
      reopen.kind === 'reopen-mark' &&
      !reopen.awaits
    )
  }
  const idleValue = (key: string): string | undefined => {
    const value = store.getRecord(sessionId)?.options?.[key]
    return value !== undefined &&
      adapter.canSetOptionWhileIdle?.({ sessionId, fence, key, value }) === true
      ? value
      : undefined
  }
  // Join before yielding so the pick stays atomic with the running cycle's completion.
  if (
    !child ||
    idleValue(input.key) !== input.value ||
    context.deliveryOrder.joinOptions(sessionId, child, input.key) ||
    !(await sessionEligible()) ||
    idleValue(input.key) !== input.value ||
    context.deliveryOrder.joinOptions(sessionId, child, input.key)
  ) {
    return
  }
  const operation = context.acquireAborts.begin(
    sessionId,
    false,
    false,
    () => context.sessions.get(sessionId)?.child === child
  )
  const cycle = context.deliveryOrder.reserveOptions(sessionId, child, operation.signal, input.key)
  let finished = false
  const finish = (): void => {
    if (!finished) {
      finished = true
      operation.end()
      cycle.release()
      context.wakeDelivery(sessionId)
    }
  }
  const run = async (): Promise<void> => {
    try {
      await waitForPromiseWithSignal(cycle.before, operation.signal)
      let anyConfirmed = false
      for (;;) {
        const pending = await context.serialize(sessionId, async () => {
          const canRun = !operation.signal.aborted && (await sessionEligible())
          for (const key of canRun && !cycle.sealed ? cycle.pendingKeys : []) {
            // A re-pick while this write runs queues the key again with its newest value.
            cycle.pendingKeys.delete(key)
            const value = idleValue(key)
            if (value !== undefined) {
              const signal = operation.signal
              return {
                key,
                value,
                written: adapter.setOption({ sessionId, fence, key, value, signal })
              }
            }
          }
          if (canRun && anyConfirmed) {
            ctx.publish()
          }
          // Completion and the last claim are atomic with subsequent picks.
          finish()
          return null
        })
        if (!pending) {
          return
        }
        try {
          await pending.written
          anyConfirmed = true
        } catch (error) {
          if (!operation.signal.aborted) {
            ctx.logger.warn('confirming idle session metadata failed', {
              scope: 'idle-option',
              sessionId,
              error
            })
            if (
              ctx.agent === 'gajae-code' &&
              pending.key === 'model' &&
              isAgentSessionOptionRejectedError(error) &&
              error.refusalReason === 'optionRejected'
            ) {
              await restoreRejectedGjcModel(
                context,
                ctx,
                pending.value,
                () =>
                  !operation.signal.aborted &&
                  context.sessions.get(sessionId)?.child === child &&
                  !cycle.pendingKeys.has('model')
              )
            }
          }
        }
      }
    } catch (error) {
      if (!operation.signal.aborted) {
        ctx.logger.warn('confirming idle session metadata failed', {
          scope: 'idle-option',
          sessionId,
          error
        })
      }
    } finally {
      if (!finished) {
        await context.serialize(sessionId, async () => finish())
      }
    }
  }
  const pending = run()
  context.trackProviderOperation?.(pending)
}
