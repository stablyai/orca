import { randomUUID } from 'node:crypto'
import { isUnnamedAgyLogin } from '../../../antigravity/login/agy-login-key'
import {
  AgentSessionAcquisitionExitProvenError,
  AgentSessionAcquisitionExitUnprovenError,
  AgentSessionAcquisitionRootExitObservedError
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import {
  AgentSessionPreSpawnError,
  isAgentSessionPreSpawnError
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput
} from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { withObservedProviderExit } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-failure-text'
import { acpAgentName } from '../acp-structured-agent-definitions'
import { acquireAcpStructuredSession } from '../acp-structured-acquire'
import type { ProviderStartAttempt } from '../../../provider-process/provider-acquisition-starts'
import {
  waitForAcpExit,
  type AcpStructuredConnection
} from '../../process/acp-structured-connection'
import { AcpAgentInputClosedError, AcpConnectionClosedError } from '../../transport/acp-errors'
import { ProviderStartTimeUnreadableError } from '../../../provider-process/provider-spawned-process-identity'
import { withProviderSpawnAbsence } from '../../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import { acpRefusedStart } from './acp-startup-outcome'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import type { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import { isAcpReadySession } from '../children/acp-structured-child'
import { endExitedAcpRun } from '../children/acp-hosted-session-exit'
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import { ensureAcpUnpooledLoginTracker } from './acp-unpooled-login-tracker'
import { launchAccountTarget, sharedLaunchAccountKey } from './acp-restart-account'

/** What made Orca refuse the start. An exiting agent's input closes before its exit is seen, which is no
 *  refusal by Orca. */
function startRefusalReader(
  connection: AcpStructuredConnection | null,
  startTimeUnreadable: boolean
): () => Error | undefined {
  const lostToExit =
    startTimeUnreadable &&
    connection?.exited === true &&
    connection.lostBeforeExit instanceof AcpAgentInputClosedError
  return () => (lostToExit ? undefined : connection?.lostBeforeExit)
}

async function finalStderr(connection: AcpStructuredConnection): Promise<string> {
  return connection.stderrTailAfterExit?.() ?? connection.stderrTail()
}

export async function startAcpStructuredSession(
  deps: AcpStructuredSessionAdapterDeps,
  children: AcpStructuredChildren,
  input: StructuredAgentSessionAcquireInput,
  attempt: ProviderStartAttempt<AcpStructuredConnection>,
  now: () => number,
  graceMs: () => number,
  sharedServers?: AcpSharedServerPool
): Promise<AgentSessionAcquisition> {
  const sessionId = input.identity.sessionId
  const generation = deps.mintGeneration?.() ?? randomUUID()
  children.endings.admit(sessionId, generation)
  let releaseSpawnWindow: (() => void) | undefined
  let unpooledLogins: ReturnType<typeof ensureAcpUnpooledLoginTracker>
  try {
    // The selection is read before the spawn; the key is the login preparation left, else the
    // selection as the child spawns.
    await deps.spec.launchAccount?.atLaunch()
    let accountKey: string | undefined
    let accountTarget: string | undefined
    let launchedAccountId: string | undefined
    let savedManagedAccount = false
    const { acquisition, session } = await acquireAcpStructuredSession({
      acquire: input,
      deps,
      generation,
      ...(sharedServers ? { sharedServers } : {}),
      abandoned: () => attempt.signal.aborted,
      track: (connection, launch, releaseWindow, keptAccountKey) => {
        releaseSpawnWindow = releaseWindow
        const { launchAccount: account } = launch.spec
        const prepared = launch.preparedAccount
        // A launch on another home or store, which no saved account names, records none.
        const foreign = prepared !== undefined && 'foreign' in prepared
        const login = prepared && !('foreign' in prepared) ? prepared : undefined
        if (!connection.kept) {
          accountKey = sharedLaunchAccountKey(launch)
          accountTarget = launchAccountTarget(launch)
          launchedAccountId = foreign ? undefined : account?.launchedId?.(launch, accountKey)
          // Only a personal saved subscription (not direct login, API key, enterprise or foreign)
          // is a managed billing route; special auth routes stay `unknown` while keeping their ID.
          savedManagedAccount =
            !foreign &&
            typeof accountKey === 'string' &&
            accountKey.length > 0 &&
            launchedAccountId === accountKey &&
            !isUnnamedAgyLogin(launch.spec.agent, accountKey)
        } else if (account && keptAccountKey !== undefined) {
          accountKey = keptAccountKey
        }
        connection.onExit((_exit, requested, lost) => {
          if (!requested) {
            const active = children.sessions.get(sessionId)
            // A ready hosted session still owns the conversation after its ACP connection exits.
            // Its hosted close must settle pending input; the root-exit gate waits for an end event.
            if (
              !connection.leavesSession ||
              active?.connection !== connection ||
              !isAcpReadySession(active)
            ) {
              input.events?.observeRootExit?.()
            }
            children.recordExit(sessionId, generation, connection, lost)
          }
        })
        children.starts.track(attempt, connection)
        deps.spec.launchGate?.retain(connection)
        account?.spawned?.(connection, {
          sessionId,
          ...(accountKey === undefined ? {} : { key: accountKey }),
          ...(login ? { prepared: login } : {})
        })
        if (!connection.shared && !sharedServers && !attempt.signal.aborted) {
          unpooledLogins = ensureAcpUnpooledLoginTracker(
            children,
            deps.spec.launchAccount?.onSharedServersRetire
          )
          if (unpooledLogins) {
            const directRev = account?.directLoginRevision?.()
            const hasDirectLogin = accountKey === '' && directRev !== undefined
            const retiredBeforeTrack =
              hasDirectLogin &&
              launch.preparedDirectLoginRevision !== undefined &&
              directRev !== launch.preparedDirectLoginRevision
            unpooledLogins.track(
              sessionId,
              connection,
              accountKey,
              hasDirectLogin,
              retiredBeforeTrack
            )
          }
        }
      },
      onExit: (session) => {
        if (session && children.sessions.get(sessionId) === session) {
          endExitedAcpRun(children, session, now())
        }
      },
      onConnectionLost: (session, error) => children.connectionLost(session, error),
      poisoned: { has: children.isPoisonedSession, clear: children.clearPoisonedSession },
      onSettled: (settlement) => deps.onDispatchSettledLate?.({ sessionId, ...settlement }),
      forceClose: (id, reason) => children.stopAfterFailure(id, reason),
      interrupt: (id, reason) => children.interrupt(id, reason),
      recycleAfterCancelTimeout: (id, reason) => children.recycleAfterCancelTimeout(id, reason)
    })
    if (attempt.signal.aborted) {
      session.dispose()
      throw new Error('closed while starting')
    }
    children.sessions.set(sessionId, session)
    unpooledLogins?.applyPublished(sessionId, session)
    // Snapshot: a kept agent that exits later did take what this app sent it.
    if (session.connection.kept?.agentExited) {
      session.endedBeforeAcquire = true
      children.endedBeforeAcquire.set(sessionId, generation)
    } else {
      children.endedBeforeAcquire.delete(sessionId)
    }
    let launchAccount = acquisition.launchAccount
    if (launchAccount.kind !== 'kept' && (launchedAccountId !== undefined || savedManagedAccount)) {
      const movedAccountHome = launchAccount.movedAccountHome
      const accountHome = launchAccount.kind === 'fresh' ? launchAccount.accountHome : undefined
      launchAccount = {
        kind: 'fresh',
        route: savedManagedAccount ? 'managed' : 'unknown',
        ...(accountHome ? { accountHome } : {}),
        ...(launchedAccountId !== undefined ? { accountId: launchedAccountId } : {}),
        ...(movedAccountHome ? { movedAccountHome } : {})
      }
    }
    return {
      ...acquisition,
      launchAccount,
      ...(accountKey === undefined ? {} : { accountKey }),
      ...(accountTarget === undefined ? {} : { accountTarget })
    }
  } catch (error) {
    children.endings.retire(sessionId, generation)
    const { connection } = attempt
    const startTimeUnreadable = error instanceof ProviderStartTimeUnreadableError
    if (connection && (error instanceof AcpConnectionClosedError || startTimeUnreadable)) {
      // Wait briefly for process exit so startup failures include final diagnostics.
      await waitForAcpExit(connection, graceMs(), attempt.signal)
    }
    const refusal = startRefusalReader(connection, startTimeUnreadable)
    // Orca closing the connection first, such as on a sign-in line it cannot read, is the start's
    // cause; the exit its cleanup then causes is not the agent ending unanswered. Capture
    // spontaneous exit before close can classify it as requested.
    const exitedOnItsOwn = connection?.exited === true && !attempt.signal.aborted && !refusal()
    const cleaned = connection && (await connection.close().catch(() => false))
    // Keep the account spawn window held if a solo root failed to prove exit; release only when
    // cleaned or when a drained shared root stays open solely for live sibling leases.
    if (!connection || cleaned || connection.sharedHasLiveSiblings) {
      releaseSpawnWindow?.()
    }
    // Read after cleanup, which may be what observes the refusal; it outranks generic errors.
    const refused = refusal()
    const cause = refused ? acpRefusedStart(refused) : error
    if (connection && !cleaned) {
      // Retain failed cleanup for retry before another child can spawn.
      children.starts.retainFailed(sessionId, connection)
      throw new AgentSessionAcquisitionExitUnprovenError(cause)
    }
    if (connection?.lastCloseResult?.killDelivered && !connection.exited) {
      throw new AgentSessionAcquisitionRootExitObservedError(cause, 'kill-delivered')
    }
    const unanswered = connection && exitedOnItsOwn && !isAgentSessionPreSpawnError(error)
    // Read before the check below: a close can arrive while the last output drains.
    const stderr = unanswered ? await finalStderr(connection) : ''
    if (attempt.signal.aborted) {
      const closed = new Error(`${acpAgentName(deps.spec.agent)} was closed while starting`, {
        cause: error
      })
      throw connection ? closed : new AgentSessionPreSpawnError(closed)
    }
    // Once the exit is proven, the start's error names a CLI or folder the spawn found missing.
    if (cause instanceof Error && connection?.exited) {
      withProviderSpawnAbsence(cause, connection.spawnAbsence)
      withLostProviderOutcome(cause, connection.exitStatus)
    }
    if (unanswered) {
      throw new AgentSessionAcquisitionExitProvenError(
        withObservedProviderExit(new Error(stderr || String(error), { cause: error }))
      )
    }
    throw cause
  }
}
