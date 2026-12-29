import { recordSuccessor } from '../host/structured-agent-session-account-move-transition'
import { checkClaudeTarget } from '../../../claude/structured/launch/claude-launch-account'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { isStructuredAgentSessionStartupExpired } from '../startup/structured-agent-session-startup-attempt-contract'
import {
  heldStructuredAgentSessionAttachLock,
  type StructuredAgentSessionAttachLock
} from './structured-agent-session-attach-lock'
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
import {
  keptRunningProviderRelayPid,
  takeProviderRelayRunPlacement
} from '../../../provider-relay/app-provider-relays'
import { takeProviderRelayFrontPin } from '../../../provider-relay/provider-relay-front-pins'
import { tuiAgentToAgentKind } from '../../../../shared/agent-status/identity/agent-kind'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { isDeepStrictEqual } from 'node:util'
import { abortSignalReason } from '../../../../shared/concurrency/abort-signal-reason'
import {
  agentSessionAccountHomesEqual,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type {
  AgentSessionProcessIdentity,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAcquisition } from '../providers/structured-agent-session-adapter'
import type { NamedCheck } from '../../../codex/structured/launch/codex-structured-launch-account'
import {
  AgentSessionPreSpawnError,
  launchAccountFencedError,
  isAgentSessionPreSpawnError
} from '../providers/structured-agent-session-adapter-errors'
import { rethrowAfterAgentSessionAcquisitionCleanup } from '../termination/structured-agent-session-provider-exit-proof'
import {
  chosenAccountLaunchError,
  chosenAccountStart
} from './structured-agent-session-chosen-account'
import { journalIdentityFor } from './structured-agent-session-attach'
import type { AttachFlowInput } from './structured-agent-session-attach-flow'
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
  launched: { accountHome?: AgentSessionAccountHome; accountKey?: string; accountTarget?: string }
  checkSuccessor?: () => void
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
    const chosen = await chosenAccountStart(
      input.chosenAccounts,
      record,
      input.targetAccount,
      () => keptRunningProviderRelayPid(record.sessionId) !== null
    )
    // Right before the spawn: a close, Stop or quit that landed during any wait above launches nothing.
    if (input.acquireSignal?.aborted) {
      throw new AgentSessionPreSpawnError(abortSignalReason(input.acquireSignal))
    }
    const target = chosen ? chosen.target : input.targetAccount
    const restartAccountCurrent = chosen?.target ? undefined : input.restartAccountCurrent
    if (
      target &&
      ((record.provider !== 'claude' && record.provider !== 'codex') ||
        record.location.wslDistro !== null ||
        restartAccountCurrent ||
        !target.current())
    ) {
      throw launchAccountFencedError()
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
    const acquired: AgentSessionAcquisition & NamedCheck = await input.adapter
      .acquire({
        ...attempt,
        ...(target ? { targetAccount: target } : {}),
        restartAccountCurrent,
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
      .catch((error: unknown) => {
        throw chosen && !input.accountFence ? chosenAccountLaunchError(error) : error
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
    if (target && record.provider === 'codex') {
      const proof = acquired.launchAccount
      if (!acquired.checkNamed) {
        throw new Error('agent_session_ownership_unknown')
      }
      try {
        await acquired.checkNamed()
        input.acquireSignal?.throwIfAborted()
      } catch {
        throw new Error('agent_session_ownership_unknown')
      }
      if (
        !target.current() ||
        proof.kind !== 'fresh' ||
        proof.accountAcquisition ||
        !proof.accountHome ||
        !('path' in proof.accountHome) ||
        proof.accountHome.variable !== 'CODEX_HOME' ||
        !proof.accountHome.path ||
        !('preparedCodexHome' in proof) ||
        proof.accountHome.path !== proof.preparedCodexHome ||
        (target.accountId === null
          ? proof.route !== 'system' || proof.accountId !== undefined
          : proof.route !== 'managed' || proof.accountId !== target.accountId)
      ) {
        throw new Error('agent_session_ownership_unknown')
      }
    } else if (target) {
      const proof = acquired.launchAccount
      const recipe = proof.kind === 'fresh' ? proof.accountAcquisition?.recipe : undefined
      if (!recipe) {
        throw new Error('agent_session_ownership_unknown')
      }
      try {
        await checkClaudeTarget(target, getClaudeProfileRouter(), recipe)
        input.acquireSignal?.throwIfAborted()
      } catch {
        throw new Error('agent_session_ownership_unknown')
      }
      if (
        proof.kind !== 'fresh' ||
        !target.current() ||
        proof.route !== recipe.route ||
        !proof.accountHome ||
        !('path' in proof.accountHome) ||
        proof.accountHome.path !== recipe.home
      ) {
        throw new Error('agent_session_ownership_unknown')
      }
    }
    const { launchAccount } = acquired
    // The kept agent ended before it was reattached, so its replacement took no chosen account.
    if (
      chosen?.keptOn &&
      launchAccount.kind === 'fresh' &&
      !agentSessionAccountHomesEqual(launchAccount.accountHome ?? record.accountHome, chosen.keptOn)
    ) {
      throw new Error('agent_session_ownership_unknown')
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
    // Reattached children keep their proven launch account, not the selection resolved at reattach.
    const accountKey =
      acquired.launchAccount.kind === 'kept'
        ? (acquired.launchAccount.keptAccountKey ??
          (restartAccountCurrent ? acquired.accountKey : undefined))
        : acquired.accountKey
    const accountTarget =
      acquired.launchAccount.kind === 'kept' ? undefined : acquired.accountTarget
    return {
      record: proved,
      acquisitionGeneration: acquired.acquisitionGeneration,
      checkSuccessor: target
        ? () =>
            recordSuccessor(
              target,
              proved,
              acquired.acquisitionGeneration,
              acquired.launchAccount,
              fence
            )
        : undefined,
      launched: {
        ...(accountHome ? { accountHome } : {}),
        ...(accountKey !== undefined ? { accountKey } : {}),
        ...(accountTarget !== undefined ? { accountTarget } : {})
      }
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
