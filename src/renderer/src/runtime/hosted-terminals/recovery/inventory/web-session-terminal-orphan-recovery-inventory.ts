import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalOrphanAdoptionClaim,
  RuntimeTerminalSummaryWithoutPreview
} from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { toRuntimeWorktreeSelector } from '../../../rpc/targets/runtime-worktree-selector'
import { isTerminalListResult } from './web-session-terminal-orphan-recovery-inventory-validation'
import {
  clearSurfaceInventoryAbsence,
  confirmSurfaceInventoryAbsence,
  readStableSurfaceRecoveryFailure
} from '../evidence/web-session-terminal-orphan-recovery-cache'
import {
  hasExactTerminalRetirementProof,
  hasStrongOrphanIdentity,
  withoutHostAttestation,
  type RecoverySurface
} from '../surfaces/web-session-terminal-orphan-recovery-surface'
import { runInTerminalRecoveryRpcLane } from '../scheduling/web-session-terminal-orphan-recovery-rpc-lane'
import { groupedBy } from '#shared/collections/grouped-by'
import { hostScopeCensusIsComplete } from '#shared/execution-host/runtime-listing-host-scope'

type RuntimeCall = (args: {
  selector: string
  method: string
  params: unknown
  timeoutMs: number
  expectedEnvironmentPairingRevision?: number
}) => Promise<RuntimeRpcResponse<unknown>>

type TerminalOrphanInventoryResolution = {
  retained: RecoverySurface[]
  removed: Set<string>
  claims: RuntimeTerminalOrphanAdoptionClaim[]
  topologyRevision: number
}

type EvidenceArgs = Parameters<typeof readStableSurfaceRecoveryFailure>[0]

/** Splits off panes that need no listing: proven closed, sharing a handle, or already failed on this frame. */
function partitionCandidates(
  candidates: readonly RecoverySurface[],
  snapshot: RuntimeMobileSessionTabsResult,
  evidenceOf: (surface: RecoverySurface) => EvidenceArgs
): { removed: Set<string>; retained: RecoverySurface[]; toList: RecoverySurface[] } {
  const removed = new Set<string>()
  const open: RecoverySurface[] = []
  for (const surface of candidates) {
    if (hasExactTerminalRetirementProof(snapshot, surface)) {
      removed.add(surface.surfaceKey)
    } else {
      open.push(surface)
    }
  }
  const byHandle = groupedBy(open, (surface) => surface.handle)
  const sharingHandle: RecoverySurface[] = []
  const failedBefore: RecoverySurface[] = []
  const toList: RecoverySurface[] = []
  for (const surface of open) {
    if (byHandle.get(surface.handle)!.length > 1) {
      sharingHandle.push(surface)
    } else if (readStableSurfaceRecoveryFailure(evidenceOf(surface))) {
      failedBefore.push(surface)
    } else {
      toList.push(surface)
    }
  }
  return { removed, retained: [...sharingHandle, ...failedBefore], toList }
}

function indexListedTerminals(
  terminals: readonly RuntimeTerminalSummaryWithoutPreview[],
  handles: ReadonlySet<string>
): { byHandle: Map<string, RuntimeTerminalSummaryWithoutPreview>; repeated: Set<string> } {
  const byHandle = new Map<string, RuntimeTerminalSummaryWithoutPreview>()
  const repeated = new Set<string>()
  for (const terminal of terminals) {
    if (!handles.has(terminal.handle)) {
      continue
    }
    if (byHandle.has(terminal.handle)) {
      repeated.add(terminal.handle)
    } else {
      byHandle.set(terminal.handle, terminal)
    }
  }
  return { byHandle, repeated }
}

/** The claim that adopts a listed terminal, or null when it is not provably this pane's orphan. */
function adoptionClaim(
  terminal: RuntimeTerminalSummaryWithoutPreview,
  surface: RecoverySurface,
  worktreeId: string
): RuntimeTerminalOrphanAdoptionClaim | null {
  const { handle, ptyId, incarnationId } = terminal
  if (surface.pending && (!surface.expectedPtyId || ptyId !== surface.expectedPtyId)) {
    return null
  }
  if (!ptyId || !incarnationId || !hasStrongOrphanIdentity(terminal, surface, worktreeId)) {
    return null
  }
  return { terminal: handle, ptyId, incarnationId, tabId: surface.tabId, leafId: surface.leafId }
}

export async function resolveTerminalOrphanInventory({
  candidates,
  snapshot,
  environmentId,
  call,
  expectedEnvironmentPairingRevision,
  expectedRuntimeId,
  isCurrent
}: {
  candidates: readonly RecoverySurface[]
  snapshot: RuntimeMobileSessionTabsResult
  environmentId: string
  call: RuntimeCall
  expectedEnvironmentPairingRevision?: number
  expectedRuntimeId?: string
  isCurrent: () => boolean
}): Promise<TerminalOrphanInventoryResolution | null> {
  const evidenceOf = (surface: RecoverySurface): EvidenceArgs => ({
    environmentId,
    snapshot,
    surface,
    expectedEnvironmentPairingRevision
  })
  const absenceEvidenceOf = (surface: RecoverySurface) => ({
    ...evidenceOf(surface),
    expectedRuntimeId
  })
  const { removed, retained, toList } = partitionCandidates(candidates, snapshot, evidenceOf)
  const retainUnlisted = (): TerminalOrphanInventoryResolution => ({
    retained: [...retained, ...toList.map(withoutHostAttestation)],
    removed,
    claims: [],
    topologyRevision: 0
  })
  if (toList.length === 0 || toList.length > 64) {
    return retainUnlisted()
  }
  if (!isCurrent()) {
    return null
  }
  const handles = toList.map((surface) => surface.handle)
  let response: RuntimeRpcResponse<unknown> | null
  try {
    response = await runInTerminalRecoveryRpcLane(isCurrent, () =>
      call({
        selector: environmentId,
        method: 'terminal.list',
        params: {
          worktree: toRuntimeWorktreeSelector(snapshot.worktree),
          handles,
          requireFreshPtyLiveness: true,
          includeVisualLayouts: false,
          includePreview: false
        },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision
      })
    )
  } catch {
    response = null
  }
  if (!isCurrent()) {
    return null
  }
  if (response === null || !response.ok || !isTerminalListResult(response.result)) {
    return retainUnlisted()
  }
  const listed = response.result
  const { byHandle, repeated } = indexListedTerminals(listed.terminals, new Set(handles))
  // Old hosts omit hostScope, so absence proves no exit. omittedHostIds peers disclose scope without making this host incomplete (#18595).
  const absenceIsEvidence = !listed.truncated && hostScopeCensusIsComplete(listed.hostScope)
  const claims: RuntimeTerminalOrphanAdoptionClaim[] = []
  for (const surface of toList) {
    const terminal = byHandle.get(surface.handle)
    if (terminal || surface.pending) {
      clearSurfaceInventoryAbsence(absenceEvidenceOf(surface))
    }
    if (terminal) {
      const claim = repeated.has(surface.handle)
        ? null
        : adoptionClaim(terminal, surface, snapshot.worktree)
      if (claim) {
        claims.push(claim)
      } else {
        // Fresh liveness attests this handle under a replacement PTY: rebind, never retire on ID rotation (#11495). Handle is identity; removal still requires explicit retiredTerminalSurfaces or two authoritative absences (docs/agents-md-refs/ssh-execution-boundary.md).
        retained.push(surface)
      }
    } else if (
      !surface.pending &&
      absenceIsEvidence &&
      confirmSurfaceInventoryAbsence(absenceEvidenceOf(surface))
    ) {
      removed.add(surface.surfaceKey)
    } else {
      retained.push(withoutHostAttestation(surface))
    }
  }
  return {
    retained,
    removed,
    claims,
    topologyRevision: listed.topologyRevisions?.[snapshot.worktree] ?? 0
  }
}
