import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import type { AgentSessionTurnContext } from '../operations/structured-agent-session-turns'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'
import { notePickedSessionLaunchOption } from './structured-agent-session-launch-reset'
import {
  clearPendingInteractionMode,
  pendingInteractionModeEntry
} from './structured-agent-session-interaction-mode-pending'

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
  const eligible = async (value: string): Promise<boolean> => {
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
      record.options?.[input.key] === value &&
      !structuredAgentSessionSendBlock(record) &&
      adapter.canSetOptionWhileIdle?.({ sessionId, fence, key: input.key, value }) === true &&
      !work.working() &&
      !work.hasActionablePrompt() &&
      !context.childWorkOpen(sessionId) &&
      reopen.kind === 'reopen-mark' &&
      !reopen.awaits
    )
  }
  if (
    !(await eligible(input.value)) ||
    !child ||
    context.deliveryOrder.joinOptions(sessionId, child)
  ) {
    return
  }
  const operation = context.acquireAborts.begin(
    sessionId,
    false,
    false,
    () => context.sessions.get(sessionId)?.child === child
  )
  const cycle = context.deliveryOrder.reserveOptions(sessionId, child, operation.signal)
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
      let confirmed: string | undefined
      for (;;) {
        const pending = await context.serialize(sessionId, async () => {
          if (
            !operation.signal.aborted &&
            confirmed !== undefined &&
            (await eligible(confirmed)) &&
            cycle.demand !== 'refresh'
          ) {
            ctx.publish()
          }
          const value = store.getRecord(sessionId)?.options?.[input.key]
          if (
            operation.signal.aborted ||
            cycle.demand !== 'refresh' ||
            value === undefined ||
            !(await eligible(value))
          ) {
            // Completion and the last claim are atomic with subsequent picks.
            finish()
            return null
          }
          cycle.demand = 'idle'
          const pendingEntry =
            input.key === 'interactionMode' ? pendingInteractionModeEntry(sessionId) : undefined
          return {
            value,
            pendingEntry,
            written: adapter.setOption({
              sessionId,
              fence,
              key: input.key,
              value,
              signal: operation.signal
            })
          }
        })
        if (!pending) {
          return
        }
        confirmed = undefined
        try {
          await pending.written
          confirmed = pending.value
          if (pending.pendingEntry) {
            clearPendingInteractionMode(sessionId, pending.value, pending.pendingEntry)
          }
        } catch (error) {
          if (!operation.signal.aborted) {
            ctx.logger.warn('confirming idle session metadata failed', {
              scope: 'idle-option',
              sessionId,
              error
            })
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
