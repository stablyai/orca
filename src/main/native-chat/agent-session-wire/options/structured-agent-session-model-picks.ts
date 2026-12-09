import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { structuredModelEfforts } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type { AgentModelCatalogService } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { structuredAgentSessionOptionOverridesRefusal } from './structured-agent-session-option-intent'

function rejectPick(message: string): never {
  throw agentSessionRefusalError(
    'agent_session_operation_invalid',
    { reason: 'optionRejected' },
    message
  )
}

export async function configureStructuredAgentSessionModel(
  context: Pick<
    StructuredAgentSessionMutationContext,
    'deps' | 'sessions' | 'serialize' | 'now' | 'publish'
  >,
  readCatalog: AgentModelCatalogService['read'],
  input: { sessionId: string; model?: string; effort?: string; assertTarget: () => void }
) {
  const { sessionId, model, effort } = input
  const { store, agents, adapter } = context.deps
  const before = store.getRecord(sessionId)
  if (!before) {
    return rejectPick('Chat session is unavailable.')
  }
  const picks = {
    ...(model === undefined ? {} : { model }),
    ...(effort === undefined ? {} : { effort })
  }
  const changes = model !== undefined || effort !== undefined
  const catalog = changes
    ? await readCatalog({
        agent: before.provider,
        sessionId,
        inSessionWorkspace: true,
        selectedModel: model,
        waitForListing: true,
        progress: false,
        verifiedOnly: true
      })
    : null

  return context.serialize(sessionId, async () => {
    const session = context.sessions.get(sessionId)
    const child = session?.child
    const live =
      changes && child?.phase === 'ready'
        ? await adapter.readOptions?.({ sessionId, fence: child.fence })
        : undefined
    input.assertTarget()
    const record = store.getRecord(sessionId)
    if (
      record?.provider !== before.provider ||
      record.lease.runtimeFence !== before.lease.runtimeFence
    ) {
      return rejectPick('The chat session changed while reading options. Run the command again.')
    }

    let saved = record.options
    if (catalog) {
      const refusal = structuredAgentSessionOptionOverridesRefusal(agents, record.provider, picks)
      if (refusal) {
        return rejectPick(refusal.message ?? 'The agent does not support this session option.')
      }
      if (effort !== undefined && live?.effortFixed) {
        return rejectPick(
          'The running agent does not support changing reasoning effort in this chat.'
        )
      }
      const models =
        catalog.origin === 'unknown'
          ? (live?.models.filter((row) => live.listedModelIds?.includes(row.id)) ?? [])
          : catalog.models
      const selectedModel =
        model ?? saved?.model ?? live?.current.model ?? models.find((row) => row.isDefault)?.id
      const selected = models.find((row) => row.id === selectedModel)
      if (!selected) {
        return rejectPick(
          models.length === 0
            ? `No model catalog is available for ${record.provider} in this chat.`
            : `Model ${selectedModel ?? '(provider default)'} is not listed for ${record.provider} in this chat.`
        )
      }
      const selectedEffort = effort ?? saved?.effort
      if (selectedEffort !== undefined) {
        const supported = selected.effortsKnown === false ? [] : structuredModelEfforts(selected)
        if (!supported.some((choice) => choice.value === selectedEffort)) {
          return rejectPick(
            `Effort ${selectedEffort} is not supported for ${selected.id}. Available levels: ${supported.map((choice) => choice.value).join(', ') || 'none'}.`
          )
        }
      }

      const stamp = store.recordStamp(sessionId)
      saved = (
        await store.updateRecord(
          sessionId,
          {
            kind: 'options',
            args: {
              sessionId,
              fence: record.lease.runtimeFence,
              options: { ...saved, ...picks },
              now: context.now()
            }
          },
          () => {
            input.assertTarget()
            if (store.recordStamp(sessionId) !== stamp) {
              rejectPick('The chat session changed before saving options. Run the command again.')
            }
          }
        )
      ).options
      if (model !== undefined) {
        adapter.noteModelPick?.({ sessionId, fence: record.lease.runtimeFence })
      }
      if (session && context.sessions.get(sessionId) === session) {
        context.publish(sessionId, session.journal)
      }
    }
    return {
      agent: record.provider,
      model: saved?.model ?? null,
      effort: saved?.effort ?? null,
      ...(changes ? { appliesOn: 'next-turn' as const } : {})
    }
  })
}
