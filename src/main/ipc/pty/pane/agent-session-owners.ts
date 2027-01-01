import {
  classifyTerminalCreationFailure,
  terminalExitError
} from '#shared/terminal/pty/lifecycle/terminal-start-failure'
import type { AgentSessionOwnerBinding } from '#shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { ClaimedAgentPtyOwnerRegistry } from '#shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { isPtyIncarnationId } from '#shared/terminal/pty/lifecycle/pty-incarnation'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyRegistryPart } from '../../../runtime/terminal/lifecycle/pty-registry-part'
import { providerSnapshotLead } from '../../../runtime/terminal/output/provider-sequence-reconciliation'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import { ptyIncarnationById, ptyOwnership } from '../../../providers/pty/ownership-state'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { registeredPtyProviders, tryGetProviderForPty } from '../../../providers/pty/registry'

// Coordinate claims across provider boundaries, including shared namespaces reached through different relays.
export const agentSessionOwners = new ClaimedAgentPtyOwnerRegistry()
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
  // Live output starts before the end of a copy that runs ahead, so its cut escape does not fit there.
  const ahead = result.providerSequence && providerSnapshotLead(result.providerSequence) > 0
  const pendingEscape = ahead ? undefined : result.pendingEscapeTailAnsi
  if (text !== undefined || pendingEscape || lastTitle !== undefined) {
    runtime?.parts.screens.seedTerminalRestoreTail(result.id, {
      ...(text !== undefined ? { text } : {}),
      isScreen: typeof result.snapshot === 'string',
      pendingEscape,
      ...(lastTitle !== undefined ? { lastTitle } : {})
    })
  }
  if (result.isReattach === true) {
    runtime?.parts.records.startReattachedOutputClock(result.id, {
      pid: result.pid,
      ...(result.incarnationId ? { incarnationId: result.incarnationId } : {})
    })
    runtime?.parts.agents.restoreReattachedAgentStatus(result.id)
  } else {
    runtime?.parts.records.vouchSpawnedTerminal(result.id)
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
  registry: Pick<PtyRegistryPart, 'assertPtyRegistrationAllowed'> | undefined,
  result: PtySpawnResult
): void {
  try {
    registry?.assertPtyRegistrationAllowed(result.id, result.incarnationId)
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
