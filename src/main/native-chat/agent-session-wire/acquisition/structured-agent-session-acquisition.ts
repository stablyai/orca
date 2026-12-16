import { isStructuredAgentSessionStartupExpired } from '../startup/structured-agent-session-startup-attempt-contract'
import {
  heldStructuredAgentSessionAttachLock,
  type StructuredAgentSessionAttachLock
} from './structured-agent-session-attach-lock'
import { CodexKeptWorkActiveError } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import {
  keptProviderRelayUnreachableErrorWithin,
  providerRelayRebinding
} from '../../../provider-relay/provider-relay-kept-rebind'
import { sharedCodexServerPool } from '../../../codex/app-server/shared-servers/codex-shared-server-pool'
import { rebindKeptStructuredAgentSessionAgent } from '../startup/structured-agent-session-kept-agent'
import type {
  StructuredAgentSessionAttachContext,
  StructuredAgentSessionAttachOptions
} from './structured-agent-session-attach-context'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../shared/agent-session/agent-session-wire'
import { refuse } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { recordStructuredChatAgentStart } from '../../../telemetry/structured-chat-dispatch'
import { takeProviderRelayRunPlacement } from '../../../provider-relay/app-provider-relays'
import { takeProviderRelayFrontPin } from '../../../provider-relay/provider-relay-front-pins'
import { tuiAgentToAgentKind } from '../../../../shared/agent-status/identity/agent-kind'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { isDeepStrictEqual } from 'node:util'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import '../providers/structured-agent-session-adapter'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../providers/structured-agent-session-adapter-errors'
import { rethrowAfterAgentSessionAcquisitionCleanup } from '../termination/structured-agent-session-provider-exit-proof'
import { journalIdentityFor } from './structured-agent-session-attach'
import type { AttachFlowInput } from './structured-agent-session-attach-flow'
import '../startup/structured-agent-session-startup-attempt'
import { mintStructuredAgentSessionStartupAttempt } from '../startup/structured-agent-session-startup-attempt-mint'
import { noteAgentProcessChat } from '../../../memory/agent-process-registry'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

/** Runtime labels identify the holder, not process identity. */
function sameOwnerProcess(
  stored: AgentSessionProcessIdentity,
  acquired: AgentSessionProcessIdentity
): boolean {
  const { runtime: _storedRuntime, ...storedProcess } = stored
  const { runtime: _acquiredRuntime, ...acquiredProcess } = acquired
  return isDeepStrictEqual(storedProcess, acquiredProcess)
}

/** Spawn makes a reservation real; the store grants write authority afterward. */
export async function acquireOwner(
  input: AttachFlowInput,
  record: AgentSessionRecord
): Promise<{
  record: AgentSessionRecord
  acquisitionGeneration: string
  accountHome?: AgentSessionAccountHome
  accountKey?: string
}> {
  const fence = record.lease.runtimeFence
  const spawnToken = record.lease.reservedSpawnToken
  if (!spawnToken) {
    throw new Error('agent_session_ownership_unknown')
  }
  try {
    try {
      await input.onAcquiring?.()
    } catch (error) {
      throw new AgentSessionPreSpawnError(error)
    }
    const permissionMode = await input.launchPermissionMode?.(record)
    try {
      await input.assertNoTerminalWriter?.(record)
    } catch (error) {
      // Not a code: a code message would travel as the census's own conflict, not this reason.
      throw new AgentSessionPreSpawnError(error, {
        reason: 'conversationOpenInTerminal',
        message: 'a terminal may still be writing this conversation'
      })
    }
    // Right before the spawn: a close, Stop or quit that landed during any wait above launches nothing.
    if (input.acquireSignal?.aborted) {
      throw new AgentSessionPreSpawnError(abortSignalReason(input.acquireSignal))
    }
    const attempt = mintStructuredAgentSessionStartupAttempt({
      record,
      identity: journalIdentityFor(record, input.params),
      // Retry the existing reservation instead of spawning a second child.
      spawnToken,
      ...(permissionMode ? { permissionMode } : {}),
      ...(input.eventSink ? { events: input.eventSink } : {}),
      ...(input.acquireSignal ? { signal: input.acquireSignal } : {}),
      ...(input.startupOptions ? { startupOptions: input.startupOptions } : {}),
      ...(input.startupAttemptId ? { attemptId: input.startupAttemptId } : {}),
      ...(input.accountFence ? { accountFence: input.accountFence } : {})
    })
    const progress = input.onStartupAttempt?.(attempt)
    const acquired = await input.adapter
      .acquire({
        ...attempt,
        startedFor: input.startedFor,
        passiveRelayRebind: input.passiveRelayRebind,
        ...(input.recordPhase ? { recordPhase: input.recordPhase } : {}),
        onSpawned: async (process) => {
          progress?.spawned()
          record = await input.store.commitProcessIdentity({
            sessionId: record.sessionId,
            fence,
            process,
            placement: takeProviderRelayRunPlacement(record.sessionId, spawnToken),
            now: input.now()
          })
        }
      })
      // The launch's front pin served its spawn, or the launch failed: none outlives it.
      .finally(() => takeProviderRelayFrontPin({ chatKey: record.sessionId, spawnToken }))
    if (record.lease.ownerProcess === null) {
      await input.store.commitProcessIdentity({
        sessionId: record.sessionId,
        fence,
        process: acquired.process,
        placement: takeProviderRelayRunPlacement(record.sessionId, spawnToken),
        now: input.now()
      })
    } else if (!sameOwnerProcess(record.lease.ownerProcess, acquired.process)) {
      throw new Error('agent_session_ownership_unknown')
    }
    // Only a provider on this machine's own process table can be sampled for its chat's row.
    if (
      record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
      record.location.wslDistro === null
    ) {
      noteAgentProcessChat(acquired.process.pid, record.sessionId)
    }
    const proved = await input.store.proveOwner({
      sessionId: record.sessionId,
      fence,
      ...(acquired.link ? { link: acquired.link } : {}),
      launchAccount: acquired.launchAccount,
      now: input.now()
    })
    if (record.lease.claimStatus !== 'live') {
      recordStructuredChatAgentStart(
        {
          agent_kind: isTuiAgent(record.provider) ? tuiAgentToAgentKind(record.provider) : 'other',
          launch_source: 'unknown',
          request_kind: record.providerHandleChain.length > 0 ? 'resume' : 'new'
        },
        input.telemetryCaller ?? (() => input.callerKey)
      )
    }
    const accountHome =
      acquired.launchAccount.kind === 'kept'
        ? proved.launchedAccount?.accountHome
        : acquired.launchAccount.kind === 'fresh'
          ? acquired.launchAccount.accountHome
          : undefined
    // Reattached children keep their launch account, not the selection resolved at reattach.
    const accountKey = acquired.launchAccount.kind === 'kept' ? undefined : acquired.accountKey
    return {
      record: proved,
      acquisitionGeneration: acquired.acquisitionGeneration,
      ...(accountHome ? { accountHome } : {}),
      ...(accountKey !== undefined ? { accountKey } : {})
    }
  } catch (error) {
    if (isAgentSessionPreSpawnError(error)) {
      throw error
    }
    return rethrowAfterAgentSessionAcquisitionCleanup(input.adapter, record.sessionId, error)
  }
}

export const unsupportedAgentSessionAttach =
  (): AgentSessionMutationResult<AgentSessionAttachResult> => ({
    ok: false,
    refusal: refuse(
      'structured_agent_session_unsupported',
      { reason: 'hostUnsupported' },
      'This execution host cannot create the requested structured agent session.'
    )
  })

export function restoreKeptChatAfterRefusal(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  options: StructuredAgentSessionAttachOptions,
  signal: AbortSignal,
  error: unknown
): void {
  options.onAcquisitionFailed?.(error)
  if (options.startedFor === undefined) {
    return
  }
  const held = keptProviderRelayUnreachableErrorWithin(error)
  const session = context.sessions.get(sessionId)
  const flight = context.runtimeState.startFlights.get(sessionId)
  if (
    !(held instanceof CodexKeptWorkActiveError) ||
    !session ||
    session.child ||
    !flight ||
    flight.attemptId !== options.startupAttemptId
  ) {
    return
  }
  const restore = context.runtimeState.acquireAborts.begin(sessionId)
  const current = () =>
    !restore.signal.aborted &&
    !signal.aborted &&
    context.sessions.get(sessionId) === session &&
    !session.child &&
    !context.runtimeState.startFlights.has(sessionId) &&
    sharedCodexServerPool().canPassivelyRestore(sessionId, held.run)
  void context.tasks.trackAttach(
    flight.outcome
      .then(async () => {
        if (!current() || providerRelayRebinding(sessionId)) {
          return
        }
        let entering = true
        await rebindKeptStructuredAgentSessionAgent(
          async () => session,
          {
            ...context,
            serialize: (id, step) =>
              context.serialize(id, () => {
                if (entering && !current()) {
                  throw new Error('kept chat restore superseded')
                }
                entering = false
                return step()
              })
          },
          sessionId
        )
      })
      .catch(() => {})
      .finally(restore.end)
  )
}

export async function withAttachAbort<T>(
  context: StructuredAgentSessionAttachContext,
  sessionId: string,
  options: StructuredAgentSessionAttachOptions,
  run: (lock: StructuredAgentSessionAttachLock) => Promise<T>
): Promise<T> {
  // Register cancellation before any phase; background-start locks already registered their controller.
  const acquire = options.lock ? null : context.runtimeState.acquireAborts.begin(sessionId)
  const lock = options.lock ?? heldStructuredAgentSessionAttachLock(acquire?.signal)
  try {
    return await run(lock)
  } finally {
    acquire?.end()
    if (isStructuredAgentSessionStartupExpired(lock.signal.reason)) {
      options.onStartupExpired?.()
    } else if (lock.signal.aborted) {
      options.onAborted?.()
    }
  }
}
