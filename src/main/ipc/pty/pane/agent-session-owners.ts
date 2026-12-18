import { agentSessionOwnerBindingsEqual } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner-snapshot'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  classifyTerminalCreationFailure,
  terminalExitError
} from '../../../../shared/terminal/pty/lifecycle/terminal-start-failure'
import type { AgentSessionOwnerBinding } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { agentSessionOwners } from './agent-session-owner-registry'
import { isPtyIncarnationId } from '../../../../shared/terminal/pty/lifecycle/pty-incarnation'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { ptyIncarnationById, ptyOwnership } from '../provider/ownership-state'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { hasAttachedPtyIdentity } from '../provider/restored-shutdown'
import { registeredPtyProviders, tryGetProviderForPty } from '../provider/registry'

export { agentSessionOwners }

let agentSessionOwnerReconciliation: Promise<void> | null = null
// Bound spawn-gating reconciliation; stalled relay listings must reject as unknown ownership.
const OWNER_LISTING_DEADLINE_MS = 5_000

// Spawn-result restores bypass onPtyData; both entry points must seed list/read history. The empty-record guard prevents duplicate seeding.
export function seedTerminalRestoreRecordsFromSpawnResult(
  runtime: OrcaRuntimeService | undefined,
  result: PtySpawnResult
): void {
  const text =
    typeof result.snapshot === 'string' && result.snapshot.length > 0
      ? result.snapshot
      : typeof result.coldRestore?.scrollback === 'string' &&
          result.coldRestore.scrollback.length > 0
        ? result.coldRestore.scrollback
        : typeof result.replay === 'string' && result.replay.length > 0
          ? result.replay
          : undefined
  const lastTitle =
    typeof result.lastTitle === 'string' && result.lastTitle.length > 0
      ? result.lastTitle
      : undefined
  if (text !== undefined || lastTitle !== undefined) {
    runtime?.seedTerminalRestoreTail?.(result.id, {
      ...(text !== undefined ? { text } : {}),
      ...(lastTitle !== undefined ? { lastTitle } : {})
    })
  }
  if (result.isReattach === true) {
    runtime?.startReattachedOutputClock?.(result.id, {
      pid: result.pid,
      ...(result.incarnationId ? { incarnationId: result.incarnationId } : {})
    })
    runtime?.restoreReattachedAgentStatus?.(result.id)
  } else {
    runtime?.vouchSpawnedTerminal?.(result.id)
  }
}

export function assertSpawnReplyWasLive(result: PtySpawnResult): void {
  if (!result.exitedBeforeSpawnReply) {
    return
  }
  // Lower layers may canonicalize IDs; controller-local pending identity cannot prove this exit.
  const error = Object.assign(
    terminalExitError('agent_session_exited_during_start', result.exitCause, result.incarnationId),
    {
      agentSessionOperationOutcome: 'unknown' as const
    }
  )
  throw classifyTerminalCreationFailure(error, result)
}

export function assertSpawnRegistrationAllowed(
  runtime: Pick<OrcaRuntimeService, 'assertPtyRegistrationAllowed'> | undefined,
  result: PtySpawnResult
): void {
  try {
    runtime?.assertPtyRegistrationAllowed?.(result.id, result.incarnationId)
  } catch (error) {
    throw classifyTerminalCreationFailure(error, result)
  }
}

export async function reconcileAgentSessionOwnerListings(): Promise<void> {
  if (agentSessionOwnerReconciliation) {
    return await agentSessionOwnerReconciliation
  }
  const reconciliation = (async () => {
    const deadlineMs = Date.now() + OWNER_LISTING_DEADLINE_MS
    const listings = await Promise.all(
      registeredPtyProviders().map(async ({ provider, hostId }) => ({
        hostId,
        sessions: await provider.listProcesses({ deadlineMs }).catch(() => {
          throw new Error('agent_session_ownership_unknown')
        })
      }))
    )
    const advertisedOwners: AgentSessionOwnerBinding[] = []
    const advertisedOwnerSessions: {
      id: string
      hostId: ExecutionHostId
      incarnationId: string
    }[] = []
    for (const { hostId, sessions } of listings) {
      for (const session of sessions) {
        const incarnationId = session.incarnationId
        let hasAdvertisedOwner = false
        for (const owner of session.agentSessionOwners ?? []) {
          if (owner.ptyId !== session.id || !isPtyIncarnationId(incarnationId)) {
            // Without incarnation proof, a recovered claim cannot safely reject delayed exits.
            throw new Error('agent_session_ownership_unknown')
          }
          advertisedOwners.push(owner)
          hasAdvertisedOwner = true
        }
        if (hasAdvertisedOwner && isPtyIncarnationId(incarnationId)) {
          if (
            hasAttachedPtyIdentity(session.id) &&
            (ptyIncarnationById.get(session.id) !== incarnationId ||
              ptyOwnership.get(session.id) !== hostId)
          ) {
            throw new Error('agent_session_ownership_unknown')
          }
          advertisedOwnerSessions.push({ id: session.id, hostId, incarnationId })
        }
      }
    }
    agentSessionOwners.reconcileAuthoritative(advertisedOwners, {
      // Reconnecting relays can still own live PTYs; only claim-listing providers prove absence.
      isInAuthoritativeScope: (owner) => {
        const provider = tryGetProviderForPty(owner.ptyId)
        return provider?.providesAgentSessionOwnerListings?.(owner.ptyId) === true
      }
    })
    for (const session of advertisedOwnerSessions) {
      ptyOwnership.set(session.id, session.hostId)
      ptyIncarnationById.set(session.id, session.incarnationId)
    }
  })()
  agentSessionOwnerReconciliation = reconciliation
  try {
    await reconciliation
  } finally {
    if (agentSessionOwnerReconciliation === reconciliation) {
      agentSessionOwnerReconciliation = null
    }
  }
}

async function isProviderAgentSessionOwnerLive(
  provider: IPtyProvider,
  owner: AgentSessionOwnerBinding
): Promise<boolean> {
  const session = (await provider.listProcesses({ ptyIds: [owner.ptyId] })).find(
    (candidate) => candidate.id === owner.ptyId
  )
  if (!session) {
    return false
  }
  if (provider.providesAgentSessionOwnerListings?.(owner.ptyId) !== true) {
    // In-process providers cannot list controller claims; exact incarnation liveness preserves their authority.
    const expectedIncarnation = ptyIncarnationById.get(owner.ptyId)
    return expectedIncarnation !== undefined && session.incarnationId === expectedIncarnation
  }
  return Boolean(
    session.agentSessionOwners?.some((candidate) =>
      agentSessionOwnerBindingsEqual(candidate, owner)
    )
  )
}

export async function isRegisteredAgentSessionOwnerLive(
  owner: AgentSessionOwnerBinding
): Promise<boolean> {
  const ownerProvider = tryGetProviderForPty(owner.ptyId)
  if (!ownerProvider) {
    // Why: an owner on a host this process cannot reach is unknown, never absent.
    throw new Error('execution_owner_unavailable')
  }
  return await isProviderAgentSessionOwnerLive(ownerProvider, owner)
}
