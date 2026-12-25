import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  RuntimeTerminalOrphanAdoptionClaim,
  RuntimeTerminalSummaryWithoutPreview
} from '../../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type { RuntimeRpcResponse } from '../../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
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
  type RecoveryDisposition,
  type RecoverySurface
} from '../surfaces/web-session-terminal-orphan-recovery-surface'
import { runInTerminalRecoveryRpcLane } from '../scheduling/web-session-terminal-orphan-recovery-rpc-lane'
import { hostScopeCensusIsComplete } from '../../../../../../shared/execution-host/runtime-listing-host-scope'

type RuntimeCall = (args: {
  selector: string
  method: string
  params: unknown
  timeoutMs: number
  expectedEnvironmentPairingRevision?: number
}) => Promise<RuntimeRpcResponse<unknown>>

export type TerminalOrphanInventoryResolution = {
  retained: RecoverySurface[]
  removed: Set<string>
  claims: RuntimeTerminalOrphanAdoptionClaim[]
  topologyRevision: number
}

function fallback(
  retainedBeforeListing: readonly RecoverySurface[],
  inventorySurfaces: readonly RecoverySurface[],
  removed: ReadonlySet<string>
): TerminalOrphanInventoryResolution {
  return {
    retained: [...retainedBeforeListing, ...inventorySurfaces.map(withoutHostAttestation)],
    removed: new Set(removed),
    claims: [],
    topologyRevision: 0
  }
}

export async function resolveTerminalOrphanInventory(args: {
  candidates: readonly RecoverySurface[]
  snapshot: RuntimeMobileSessionTabsResult
  environmentId: string
  call: RuntimeCall
  expectedEnvironmentPairingRevision?: number
  isCurrent: () => boolean
}): Promise<TerminalOrphanInventoryResolution | null> {
  const {
    candidates,
    snapshot,
    environmentId,
    call,
    expectedEnvironmentPairingRevision,
    isCurrent
  } = args
  const retiredSurfaces = candidates.filter((surface) =>
    hasExactTerminalRetirementProof(snapshot, surface)
  )
  const provenRemoved = new Set(retiredSurfaces.map((surface) => surface.surfaceKey))
  const recoverableCandidates = candidates.filter(
    (surface) => !hasExactTerminalRetirementProof(snapshot, surface)
  )
  const surfacesByHandle = new Map<string, RecoverySurface[]>()
  for (const surface of recoverableCandidates) {
    const grouped = surfacesByHandle.get(surface.handle) ?? []
    grouped.push(surface)
    surfacesByHandle.set(surface.handle, grouped)
  }
  const duplicateHandles = new Set(
    [...surfacesByHandle.entries()]
      .filter(([, surfaces]) => surfaces.length > 1)
      .map(([handle]) => handle)
  )
  const duplicateSurfaces = recoverableCandidates.filter((surface) =>
    duplicateHandles.has(surface.handle)
  )
  const listableSurfaces = recoverableCandidates.filter(
    (surface) => !duplicateHandles.has(surface.handle)
  )
  const stableRetained: RecoverySurface[] = []
  const inventorySurfaces: RecoverySurface[] = []
  for (const surface of listableSurfaces) {
    const target = readStableSurfaceRecoveryFailure({
      environmentId,
      snapshot,
      surface,
      expectedEnvironmentPairingRevision
    })
      ? stableRetained
      : inventorySurfaces
    target.push(surface)
  }
  const retainedBeforeListing = [...duplicateSurfaces, ...stableRetained]
  if (inventorySurfaces.length > 64) {
    return {
      retained: [...retainedBeforeListing, ...inventorySurfaces.map(withoutHostAttestation)],
      removed: provenRemoved,
      claims: [],
      topologyRevision: 0
    }
  }
  if (inventorySurfaces.length === 0) {
    return {
      retained: retainedBeforeListing,
      removed: provenRemoved,
      claims: [],
      topologyRevision: 0
    }
  }
  if (!isCurrent()) {
    return null
  }
  const inventoryHandles = [...new Set(inventorySurfaces.map((surface) => surface.handle))]
  let listedResponse: RuntimeRpcResponse<unknown> | null
  try {
    listedResponse = await runInTerminalRecoveryRpcLane(isCurrent, () =>
      call({
        selector: environmentId,
        method: 'terminal.list',
        params: {
          worktree: toRuntimeWorktreeSelector(snapshot.worktree),
          handles: inventoryHandles,
          requireFreshPtyLiveness: true,
          includeVisualLayouts: false,
          includePreview: false
        },
        timeoutMs: 15_000,
        expectedEnvironmentPairingRevision
      })
    )
  } catch {
    listedResponse = null
  }
  if (listedResponse === null) {
    return isCurrent() ? fallback(retainedBeforeListing, inventorySurfaces, provenRemoved) : null
  }
  if (!isCurrent()) {
    return null
  }
  if (!listedResponse.ok || !isTerminalListResult(listedResponse.result)) {
    return fallback(retainedBeforeListing, inventorySurfaces, provenRemoved)
  }
  const listed = listedResponse.result
  const inventoryHandleSet = new Set(inventoryHandles)
  const listedByHandle = new Map<string, RuntimeTerminalSummaryWithoutPreview>()
  const duplicateListedHandles = new Set<string>()
  for (const terminal of listed.terminals) {
    if (!inventoryHandleSet.has(terminal.handle)) {
      continue
    }
    if (listedByHandle.has(terminal.handle)) {
      duplicateListedHandles.add(terminal.handle)
    } else {
      listedByHandle.set(terminal.handle, terminal)
    }
  }
  // Old hosts omit hostScope, so absence proves no exit. omittedHostIds peers disclose scope without making this host incomplete (#18595).
  const hostScopeUnverifiable = !hostScopeCensusIsComplete(listed.hostScope)
  const dispositions = new Map<string, RecoveryDisposition>()
  const claims: RuntimeTerminalOrphanAdoptionClaim[] = []
  for (const surface of inventorySurfaces) {
    const terminal = listedByHandle.get(surface.handle)
    let disposition: RecoveryDisposition = 'retain'
    if (terminal || surface.pending) {
      clearSurfaceInventoryAbsence({
        environmentId,
        snapshot,
        surface,
        expectedEnvironmentPairingRevision
      })
    }
    if (duplicateListedHandles.has(surface.handle)) {
      disposition = 'retain'
    } else if (!terminal) {
      if (surface.pending) {
        disposition = 'retain'
      } else if (listed.truncated || hostScopeUnverifiable) {
        disposition = 'retain'
      } else {
        disposition = confirmSurfaceInventoryAbsence({
          environmentId,
          snapshot,
          surface,
          expectedEnvironmentPairingRevision
        })
          ? 'remove'
          : 'retain'
      }
    } else if (
      surface.pending &&
      (!surface.expectedPtyId || typeof terminal.ptyId !== 'string' || terminal.ptyId.length === 0)
    ) {
      disposition = 'retain'
    } else if (surface.pending && terminal.ptyId !== surface.expectedPtyId) {
      // Fresh liveness attests this handle under a replacement PTY: rebind, never retire on ID rotation (#11495). Handle is identity; removal still requires explicit retiredTerminalSurfaces or two authoritative absences (docs/agents-md-refs/ssh-execution-boundary.md).
      disposition = 'retain'
    } else if (!hasStrongOrphanIdentity(terminal, surface, snapshot.worktree)) {
      disposition = 'retain'
    } else {
      const ptyId = terminal.ptyId
      const incarnationId = terminal.incarnationId
      if (
        typeof ptyId !== 'string' ||
        ptyId.length === 0 ||
        typeof incarnationId !== 'string' ||
        incarnationId.length === 0
      ) {
        disposition = 'retain'
        dispositions.set(surface.surfaceKey, disposition)
        continue
      }
      disposition = 'claim'
      claims.push({
        terminal: terminal.handle,
        ptyId,
        incarnationId,
        tabId: surface.tabId,
        leafId: surface.leafId
      })
    }
    dispositions.set(surface.surfaceKey, disposition)
  }
  const retainedAfterListing = inventorySurfaces
    .filter((surface) => dispositions.get(surface.surfaceKey) === 'retain')
    .map((surface) =>
      listedByHandle.has(surface.handle) ? surface : withoutHostAttestation(surface)
    )
  const removed = new Set(
    [
      ...retiredSurfaces,
      ...inventorySurfaces.filter((surface) => dispositions.get(surface.surfaceKey) === 'remove')
    ].map((surface) => surface.surfaceKey)
  )
  return {
    retained: [...retainedBeforeListing, ...retainedAfterListing],
    removed,
    claims,
    topologyRevision: listed.topologyRevisions?.[snapshot.worktree] ?? 0
  }
}
