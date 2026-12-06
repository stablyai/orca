import { randomUUID } from 'node:crypto'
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
import { AcpConnectionClosedError } from '../../transport/acp-errors'
import { withProviderSpawnAbsence } from '../../../provider-process/provider-executable-missing'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import { acpRefusedStart } from './acp-startup-outcome'
import type { AcpStructuredSessionAdapterDeps } from '../acp-structured-session-adapter-deps'
import type { AcpStructuredChildren } from '../children/acp-structured-child-lifecycle'
import type { AcpSharedServerPool } from '../../shared-server/acp-shared-server-pool'
import { matchesSharedServerRetireIdentity } from '../../shared-server/acp-shared-server-key'
import type { AcpSharedServerRetireScope } from '../../launch/acp-launch-contract'
import type { AcpStructuredChild } from '../children/acp-structured-child'

type TrackedUnpooledLogin = {
  connection: AcpStructuredConnection
  accountKey: string | undefined
  hasDirectLogin: boolean
  retired: boolean
}

export class AcpUnpooledLoginTracker {
  private readonly tracked = new Map<string, TrackedUnpooledLogin>()
  private readonly unsubscribe: () => void

  constructor(
    private readonly children: AcpStructuredChildren,
    subscribe: (listener: (scope: AcpSharedServerRetireScope) => void) => () => void
  ) {
    this.unsubscribe = subscribe((scope) => {
      for (const [sessionId, entry] of this.tracked) {
        if (!matchesSharedServerRetireIdentity(entry.accountKey, entry.hasDirectLogin, scope)) {
          continue
        }
        entry.retired = true
        const live = this.children.sessions.get(sessionId)
        if (live?.connection === entry.connection) {
          live.loginInvalidated = true
        }
      }
    })
  }

  track(
    sessionId: string,
    connection: AcpStructuredConnection,
    accountKey: string | undefined,
    hasDirectLogin: boolean,
    retired = false
  ): void {
    const entry: TrackedUnpooledLogin = { connection, accountKey, hasDirectLogin, retired }
    this.tracked.set(sessionId, entry)
    connection.onExit(() => {
      if (this.tracked.get(sessionId) === entry) {
        this.tracked.delete(sessionId)
      }
    })
  }

  applyPublished(sessionId: string, session: AcpStructuredChild): void {
    const entry = this.tracked.get(sessionId)
    if (entry?.connection === session.connection && entry.retired) {
      session.loginInvalidated = true
    }
  }

  dispose(): void {
    this.unsubscribe()
    this.tracked.clear()
  }
}

export async function startAcpStructuredSession(
  deps: AcpStructuredSessionAdapterDeps,
  children: AcpStructuredChildren,
  input: StructuredAgentSessionAcquireInput,
  attempt: ProviderStartAttempt<AcpStructuredConnection>,
  now: () => number,
  graceMs: () => number,
  sharedServers?: AcpSharedServerPool,
  unpooledLogins?: AcpUnpooledLoginTracker
): Promise<AgentSessionAcquisition> {
  const sessionId = input.identity.sessionId
  const generation = deps.mintGeneration?.() ?? randomUUID()
  children.endings.admit(sessionId, generation)
  let releaseSpawnWindow: (() => void) | undefined
  try {
    // The selection is read before the spawn; the key is the login preparation left, else the
    // selection as the child spawns.
    await deps.spec.launchAccount?.atLaunch()
    let accountKey: string | undefined
    let launchedAccountId: string | undefined
    const { acquisition, session } = await acquireAcpStructuredSession({
      acquire: input,
      deps: deps,
      generation,
      ...(sharedServers ? { sharedServers } : {}),
      abandoned: () => attempt.signal.aborted,
      track: (connection, launch, releaseWindow) => {
        releaseSpawnWindow = releaseWindow
        const { launchAccount: account } = launch.spec
        const prepared = launch.preparedAccount
        // A launch on another home or store, which no saved account names, records none.
        const foreign = prepared !== undefined && 'foreign' in prepared
        const login = prepared && !('foreign' in prepared) ? prepared : undefined
        accountKey =
          account?.usedBy?.(launch) === false || foreign
            ? undefined
            : (login?.key ?? account?.current() ?? undefined)
        launchedAccountId = foreign ? undefined : account?.launchedId?.(launch, accountKey)
        connection.onExit((_exit, requested, lost) => {
          if (!requested) {
            input.events?.observeRootExit?.()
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
        if (!connection.shared && unpooledLogins) {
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
      },
      onExit: (session) => {
        if (session && children.sessions.get(sessionId) === session) {
          children.finish(session, now())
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
    return {
      ...acquisition,
      ...(accountKey === undefined ? {} : { accountKey }),
      ...(launchedAccountId === undefined ? {} : { launchedAccountId })
    }
  } catch (error) {
    children.endings.retire(sessionId, generation)
    const { connection } = attempt
    if (connection && error instanceof AcpConnectionClosedError) {
      // Wait briefly for process exit so startup failures include final diagnostics.
      await waitForAcpExit(connection, graceMs(), attempt.signal)
    }
    // Orca closing the connection first, such as on a sign-in line it cannot read, is the start's
    // cause; the exit its cleanup then causes is not the agent ending unanswered. Capture
    // spontaneous exit before close can classify it as requested.
    const exitedOnItsOwn =
      connection?.exited === true && !attempt.signal.aborted && !connection.lostBeforeExit
    const cleaned = connection && (await connection.close().catch(() => false))
    // Keep the account spawn window held if a solo root failed to prove exit; release only when
    // cleaned or when a drained shared root stays open solely for live sibling leases.
    if (!connection || cleaned || connection.sharedHasLiveSiblings) {
      releaseSpawnWindow?.()
    }
    // Read after cleanup, which may be what observes the refusal; it outranks generic errors.
    const refused = connection?.lostBeforeExit
    const cause = refused ? acpRefusedStart(refused) : error
    if (connection && !cleaned) {
      // Retain failed cleanup for retry before another child can spawn.
      children.starts.retainFailed(sessionId, connection)
      throw new AgentSessionAcquisitionExitUnprovenError(cause)
    }
    if (connection?.lastCloseResult?.killDelivered && !connection.exited) {
      throw new AgentSessionAcquisitionRootExitObservedError(cause, 'kill-delivered')
    }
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
    if (connection && exitedOnItsOwn && !isAgentSessionPreSpawnError(error)) {
      throw new AgentSessionAcquisitionExitProvenError(
        withObservedProviderExit(
          new Error(connection.stderrTail() || String(error), { cause: error })
        )
      )
    }
    throw cause
  }
}
