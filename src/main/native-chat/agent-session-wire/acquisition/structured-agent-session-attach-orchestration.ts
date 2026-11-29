import { readAttachTelemetryCaller } from './structured-agent-session-attach-telemetry'
import {
  keptProviderRelaySpawnToken,
  providerRelayReattached
} from '../../../provider-relay/app-provider-relays'
import { prepareStructuredAgentSessionAttach } from './structured-agent-session-attach-preparation'
import {
  publishAttachedChild,
  readBoundChildRewind,
  type AttachAttempt
} from './structured-agent-session-attach-publish'
import { agentSessionLeaseAdmitsWriter } from '../../../../shared/agent-session/lifecycle/leases/agent-session-lease-adjudication'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { randomUUID } from 'node:crypto'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import { performAttach } from './structured-agent-session-attach-flow'
import { endStructuredAgentSessionReleasedChild } from './structured-agent-session-attach-failure'
import { stampFailedCreateOwnerVerdict } from './structured-agent-session-failed-create-refusal'
import {
  pinnedAgentSessionLaunchArgs,
  pinnedAgentSessionLaunchEnv
} from './structured-agent-session-launch-env'
import '../termination/structured-agent-session-dead-generation-settlement'
import { settleStaleStructuredAgentSessionState } from '../termination/structured-agent-session-stale-state-settlement'
import { structuredAgentSessionFailureWordsContext } from '../operations/structured-agent-session-send-preparation'
import type {
  StructuredAgentSessionAttachContext,
  StructuredAgentSessionAttachOptions
} from './structured-agent-session-attach-context'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { structuredAgentSessionAttachPermission } from '../options/structured-agent-session-launch-permission'
import { isStructuredAgentSessionStartupExpired } from '../startup/structured-agent-session-startup-attempt-contract'
import {
  heldStructuredAgentSessionAttachLock,
  type StructuredAgentSessionAttachLock
} from './structured-agent-session-attach-lock'

import {
  type AgentSessionCreatePhaseRecorder,
  addAgentSessionCreatePhaseAttributes,
  withAgentSessionSpan
} from '../../../observability/agent-session-instrumentation'

/** The attach an agent start runs under its own lock (`structured-agent-session-start-flight`);
 *  `attachStructuredAgentSession` runs the same steps inside one `serialize`, for a client. */
export function attachStructuredAgentSessionForStart(
  context: StructuredAgentSessionAttachContext,
  callerKey: string,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionAttachOptions & { lock: StructuredAgentSessionAttachLock }
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  return runAttach(context, callerKey, params, options)
}

export function attachStructuredAgentSession(
  context: StructuredAgentSessionAttachContext,
  callerKey: string,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionAttachOptions = {}
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const sessionId = params.envelope.sessionId
  // Track from enqueue so quit drains queued attaches before eviction, preventing late orphan spawns.
  const run = (recordPhase?: AgentSessionCreatePhaseRecorder) =>
    context.tasks.trackAttach(
      (async () => {
        for (;;) {
          const selected = await context.serialize(sessionId, async () => {
            const child = context.sessions.get(sessionId)?.child
            const flight = context.runtimeState.startFlights.get(sessionId)
            // Only the owning flight publishes; replays wait outside the lane.
            if (!child && flight) {
              return { flight }
            }
            const record = context.deps.store.getRecord(sessionId)
            if (!child && record && agentSessionLeaseAdmitsWriter(record.lease)) {
              return {
                result: {
                  ok: false as const,
                  refusal: refuse(
                    'agent_session_ownership_unknown',
                    { reason: 'noProviderChild' },
                    'The session has no provider child to write to.'
                  )
                }
              }
            }
            return {
              result: await runAttach(context, callerKey, params, { ...options, recordPhase })
            }
          })
          if (selected.result !== undefined) {
            return selected.result
          }
          await selected.flight.outcome
        }
      })(),
      { sessionId, location: params.location }
    )
  if (params.envelope.expectedRuntimeFence !== null) {
    return run()
  }
  return withAgentSessionSpan(async (span) => {
    const startedAtMs = Date.now()
    const phases: Parameters<AgentSessionCreatePhaseRecorder>[0][] = []
    try {
      return await run((timing) => phases.push(timing))
    } finally {
      addAgentSessionCreatePhaseAttributes(span, {
        totalDurationMs: Math.max(0, Date.now() - startedAtMs),
        phases
      })
    }
  })
}

async function runAttach(
  context: StructuredAgentSessionAttachContext,
  callerKey: string,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionAttachOptions
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  // Register cancellation before any phase; background-start locks already registered their controller.
  const acquire = options.lock
    ? null
    : context.runtimeState.acquireAborts.begin(params.envelope.sessionId)
  const lock = options.lock ?? heldStructuredAgentSessionAttachLock(acquire?.signal)
  try {
    return await runAttachUnderAbort(context, callerKey, params, options, lock)
  } finally {
    acquire?.end()
    if (isStructuredAgentSessionStartupExpired(lock.signal.reason)) {
      options.onStartupExpired?.()
    } else if (lock.signal.aborted) {
      options.onAborted?.()
    }
  }
}

async function runAttachUnderAbort(
  context: StructuredAgentSessionAttachContext,
  callerKey: string,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionAttachOptions,
  lock: StructuredAgentSessionAttachLock
): Promise<AgentSessionMutationResult<AgentSessionAttachResult>> {
  const sessionId = params.envelope.sessionId
  const recordPhase = options.recordPhase
  const telemetryCaller = await readAttachTelemetryCaller(context, sessionId, options, lock)
  const prepared = await prepareStructuredAgentSessionAttach(context, params, options, lock)
  if (!prepared.ok) {
    return prepared
  }
  const { fenceBefore, priorRecord, priorDeathEvidence, probe, launchDirectory } = prepared
  // Attempt sinks become session-owned only on successful attach; failures close their buffered writes.
  const attemptSink = context.runtimeState.mintEventSink(sessionId)
  const attempt: AttachAttempt = {
    candidate: null,
    committed: false,
    startup: null,
    bound: null,
    rewind: null,
    catalogSource: context.deps.modelCatalog?.captureSource?.({
      provider: params.agent,
      location: params.location
    })
  }
  try {
    const attached = await performAttach({
      models: priorRecord ? undefined : options.catalogModels,
      store: context.deps.store,
      adapter: context.deps.adapter,
      agents: context.deps.agents,
      logger: context.deps.logger,
      eventSink: attemptSink.sink,
      // Drain superseded writes before starting a new child.
      onAcquiring: async () => {
        const barrier = await lock.wait(
          Promise.resolve(context.runtimeState.currentEventSink(sessionId)?.drained())
        )
        if (barrier && !barrier.ok) {
          throw barrier.error
        }
        if (params.agent === 'claude') {
          // The translator classifies against the reserved conversation's actual saved facts.
          await lock.commit(async () => {
            const conversation = await context.openConversation(sessionId, { acquisition: true })
            if (!conversation) {
              throw new Error('agent_session_identity_required')
            }
            await attemptSink.followSnapshots(
              context.sessions.snapshotSource(sessionId, conversation.journal)
            )
          })
        }
      },
      authority: {
        ...(launchDirectory ? { launchDirectory } : {}),
        // A kept agent's reattach records the token its process already carries.
        spawnToken: () =>
          keptProviderRelaySpawnToken(sessionId) ?? context.deps.mintSpawnToken?.() ?? randomUUID(),
        claimKeyId: context.deps.claimKeyId,
        handoffOperationId: params.envelope.clientOperationId,
        probe,
        ...(await lock.wait(pinnedAgentSessionLaunchArgs(context.deps.resolveLaunchArgs, params))),
        ...(await lock.wait(pinnedAgentSessionLaunchEnv(context.deps.resolveLaunchEnv, params)))
      },
      callerKey,
      telemetryCaller: () => telemetryCaller,
      params,
      now: () => context.now(),
      recordPhase,
      acquireSignal: lock.signal,
      lock,
      member: options.member,
      ...(options.member === undefined ? {} : {
        assertOpenMember: () => context.deps.journalDatabase.assertOpenMember(sessionId, options.member!)
      }),
      ...(options.startupAttemptId ? { startupAttemptId: options.startupAttemptId } : {}),
      onStartupAttempt: (startup) => {
        const record = context.deps.store.getRecord(sessionId)
        if (record) {
          attempt.catalogSource?.bind?.(record)
        }
        attempt.startup = startup
        return context.runtimeState.startupAttempts.track(sessionId, startup)
      },
      ...(options.startupOptions ? { startupOptions: options.startupOptions } : {}),
      launchPermissionMode: structuredAgentSessionAttachPermission(context, options, lock),
      assertNoTerminalWriter: async (record) => {
        await lock.wait(Promise.resolve(context.deps.assertNoTerminalWriter?.(record)))
      },
      ...(options.onAcquisitionFailed ? { onAcquisitionFailed: options.onAcquisitionFailed } : {}),
      openConversation: async (record) => {
        const conversation = await context.openConversation(record.sessionId, { acquisition: true })
        if (!conversation) {
          throw new Error('agent_session_identity_required')
        }
        return conversation.journal
      },
      onAcquisitionReleased: (cause, verdict) =>
        endStructuredAgentSessionReleasedChild(context, sessionId, cause, verdict),
      onAttached: async (attached, acquisitionGeneration, owner, launched) => {
        const fence = structuredAgentSessionConversationFence(context.deps.store, sessionId)
        const current = context.sessions.get(sessionId)?.child ?? null
        // Reattach preserves the live child’s existing sink.
        const eventSink =
          owner === 'acquired'
            ? attemptSink
            : (context.runtimeState.currentEventSink(sessionId) ?? attemptSink)
        // A reattached kept agent is the same writer: its running turn is not old work.
        if (owner === 'acquired' && !providerRelayReattached(sessionId)) {
          // Sweep old work before draining the new child’s buffered events.
          await settleStaleStructuredAgentSessionState({
            journal: attached.journal,
            sessionId,
            fence,
            acquisitionGeneration,
            deathEvidence: priorDeathEvidence,
            replaced: context.deps.store.replacedRuntime(sessionId),
            failureTextContext: structuredAgentSessionFailureWordsContext(priorRecord)
          })
        }
        eventSink.bind({
          journal: attached.journal,
          fence,
          publish: (activity) => context.subscribers.publish(sessionId, attached.journal, activity),
          publishPromptSuggestion: (suggestion) =>
            context.subscribers.promptSuggestions.publish(sessionId, suggestion),
          liveTextReaders: () => context.subscribers.liveTextReaders(sessionId),
          publishLiveText: (read) => {
            if (context.sessions.get(sessionId)?.journal === attached.journal) {
              context.subscribers.publishLiveText(sessionId, attached.journal, fence, read)
            }
          },
          observeSettledTurns: (listener) =>
            context.sessions.observeSettledTurns(sessionId, attached.journal, listener)
        })
        const { journal } = attached
        const bound = { acquisitionGeneration, owner, fence, journal, current, eventSink }
        attempt.bound = { ...bound, ...launched }
      },
      // Drain outside commits; proven children also resolve uncertain rewinds before publication.
      beforePublish: async (owner) => {
        const barrier = await attempt.bound?.eventSink.drained()
        if (barrier && !barrier.ok) {
          throw barrier.error
        }
        if (owner === 'kept' && attempt.bound?.current?.phase === 'ready') {
          attempt.rewind = await readBoundChildRewind(context, sessionId, attempt.bound)
        }
      },
      onPublish: async (attached, recordOutcome) => {
        const published = await publishAttachedChild(context, sessionId, attached, {
          bound: attempt.bound,
          attempt,
          attemptSink,
          fenceBefore,
          startedFor: options.startedFor,
          member: options.member,
          recordOutcome
        })
        if (published) {
          options.onPublished?.()
        }
      }
    })
    return stampFailedCreateOwnerVerdict(context.deps.store, callerKey, params.envelope, attached)
  } finally {
    if (!attempt.committed) {
      attempt.catalogSource?.release?.()
      attemptSink.close()
      if (attempt.startup) {
        context.runtimeState.startupAttempts.abandon(sessionId, attempt.startup.attemptId)
      }
    }
  }
}
