import type { AgentSessionOptionResult } from '#shared/agent-session/agent-session-wire'
import { queuedCardTurnOptions } from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { refuse } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { contextStructuredAgentSessionCurrentWork } from '../observations/structured-agent-session-current-work'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionSendBlock } from '../operations/structured-agent-session-send-preparation'
import type {
  AgentSessionTurnContext,
  TurnOutcome
} from '../operations/structured-agent-session-turns'
import {
  AgentSessionOptionRejectedError,
  isAgentSessionOptionRejectedError
} from './structured-agent-session-option-error'
import { notePickedSessionLaunchOption } from './structured-agent-session-launch-reset'
import type { StructuredAgentSessionProviderChild } from '../host/structured-agent-session-host-types'

const unsavedProviderSwitches = new WeakSet<StructuredAgentSessionProviderChild>()

const rejected = (message: string) => ({
  ok: false as const,
  refusal: refuse('agent_session_operation_invalid', { reason: 'optionRejected' }, message)
})

async function saveProviderModel(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  child: StructuredAgentSessionProviderChild,
  model: string
): Promise<Readonly<Record<string, string>>> {
  const { sessionId, fence } = ctx
  const { store } = context.deps
  const { effort: _oldEffort, ...saved } = store.getRecord(sessionId)?.options ?? {}
  const options = { ...saved, model }
  await store.replaceSessionOptions({
    sessionId,
    fence,
    options,
    pendingModelChange: null,
    now: ctx.now()
  })
  unsavedProviderSwitches.delete(child)
  notePickedSessionLaunchOption(context.sessions.get(sessionId), 'model')
  ctx.publish()
  return options
}

export async function repairProviderModelBeforeRetry(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext
): Promise<boolean> {
  const { sessionId, fence } = ctx
  const child = context.sessions.get(sessionId)?.child
  if (!child || !unsavedProviderSwitches.has(child)) {
    return false
  }
  const live = await context.deps.adapter.readOptions?.({ sessionId, fence })
  if (
    !live?.modelProvider ||
    !live.current.model ||
    context.sessions.get(sessionId)?.child !== child ||
    child.close
  ) {
    throw new AgentSessionOptionRejectedError(
      'Goose has not confirmed the provider model for Retry.'
    )
  }
  await saveProviderModel(context, ctx, child, live.current.model)
  return true
}

/** The provider belongs to the running Goose session. Save the model only after native readback. */
export async function switchStructuredAgentSessionModelProvider(
  context: StructuredAgentSessionMutationContext,
  ctx: AgentSessionTurnContext,
  pick: { key: string; value: string; envelope: { expectedRuntimeFence?: number | null } }
): Promise<TurnOutcome<AgentSessionOptionResult>> {
  const { sessionId, fence } = ctx
  if (ctx.agent !== 'goose') {
    return rejected('This chat has no model provider option.')
  }
  if (pick.envelope.expectedRuntimeFence !== fence) {
    return {
      ok: false,
      refusal: refuse(
        'agent_session_checkpoint_stale',
        { reason: 'fenceStale', currentFence: fence },
        'The chat session changed. Pick a provider for the current session.'
      )
    }
  }
  const { adapter, store } = context.deps
  const blocked = structuredAgentSessionSendBlock(store.getRecord(sessionId))
  if (blocked) {
    return blocked
  }
  const session = context.sessions.get(sessionId)
  const child = session?.child
  const input = { sessionId, fence, key: pick.key, value: pick.value }
  const work = await contextStructuredAgentSessionCurrentWork(ctx)
  if (
    child?.phase !== 'ready' ||
    child.fence !== fence ||
    child.close ||
    work.working() ||
    work.hasActionablePrompt() ||
    context.childWorkOpen(sessionId) ||
    context.deliveryOrder.hasActiveSend(sessionId) ||
    context.deliveryOrder.optionsReady(sessionId)
  ) {
    return rejected('Wait for the chat to become idle before switching providers.')
  }
  if (adapter.canSetOptionWhileIdle?.(input) !== true) {
    return rejected('This Goose session does not offer that provider.')
  }
  const previous = await adapter.readOptions?.({ sessionId, fence })
  const alreadySelected = previous?.modelProvider?.current === pick.value
  if (alreadySelected && !unsavedProviderSwitches.has(child)) {
    return { ok: true, value: { key: pick.key, value: pick.value } }
  }
  if (!alreadySelected) {
    const record = store.getRecord(sessionId)
    const queue = await ctx.journal.queuedMessages.list()
    const hasCapturedModel = queue.some((row) => {
      if (
        row.state !== 'waiting' ||
        (row.targetSelection && row.targetSelection.agent !== 'goose')
      ) {
        return false
      }
      const options = queuedCardTurnOptions(row, undefined, record ?? undefined)
      return Boolean(options?.model || options?.effort)
    })
    if (hasCapturedModel) {
      return rejected(
        'Send or remove queued messages with a model or effort selection before switching providers.'
      )
    }
  }
  const operation = context.acquireAborts.begin(
    sessionId,
    false,
    false,
    () => context.sessions.get(sessionId)?.child === child
  )
  try {
    const reported = alreadySelected
      ? { modelProvider: pick.value, model: previous.current.model }
      : await adapter.setOption({ ...input, signal: operation.signal })
    if (reported?.modelProvider !== pick.value || !reported.model) {
      return rejected('Goose did not confirm the provider and model.')
    }
    unsavedProviderSwitches.add(child)
    operation.signal.throwIfAborted()
    if (context.sessions.get(sessionId)?.child !== child || child.close) {
      return rejected('The Goose session ended while switching providers.')
    }
    const options = await saveProviderModel(context, ctx, child, reported.model)
    return { ok: true, value: { key: pick.key, value: pick.value, options } }
  } catch (error) {
    if (isAgentSessionOptionRejectedError(error)) {
      return rejected(error.message)
    }
    throw error
  } finally {
    operation.end()
  }
}
