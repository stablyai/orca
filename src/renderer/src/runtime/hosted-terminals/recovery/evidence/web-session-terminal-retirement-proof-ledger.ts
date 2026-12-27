import type { RuntimeMobileSessionTabsResult } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  appendClosedTerminalSurfaces,
  appendRetiredTerminalSurfaceProofs,
  dropClosedSurfacesOfListedTabs,
  dropRetirementProofsForLiveSurfaces
} from '../../../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'
import { getRuntimeEnvironmentConnectionGeneration } from '@/store/slices/runtime-status/runtime-status-connection-generation'
import { isRemovedSnapshot } from '../surfaces/web-session-terminal-orphan-recovery-surface-index'

const MAX_LEDGER_WORKTREES = 512

/** Retain one negotiated session-tabs.retirement-proof-delta.v1 list as a host-bounded union; republished surfaces leave it. Missing evidence proves nothing and falls back to slower host-attested inventory. */
class RetainedSurfaceEvidence<Evidence> {
  /** Why the generation: a reconnect resubscribes and the host resends its full list, so older evidence is moot. */
  private readonly byKey = new Map<string, { connectionGeneration: number; list: Evidence[] }>()

  constructor(
    private readonly append: (
      existing: readonly Evidence[] | undefined,
      added: readonly Evidence[]
    ) => Evidence[],
    private readonly dropRepublished: (
      list: readonly Evidence[],
      tabs: RuntimeMobileSessionTabsResult['tabs']
    ) => Evidence[]
  ) {}

  forget(key: string): void {
    this.byKey.delete(key)
  }

  /** Everything the host has sent for `key`; returns `sent` itself when that adds nothing. */
  merge(
    key: string,
    connectionGeneration: number,
    sent: Evidence[] | undefined,
    tabs: RuntimeMobileSessionTabsResult['tabs']
  ): Evidence[] | undefined {
    const cached = this.byKey.get(key)
    this.byKey.delete(key)
    // Omission means forget, unlike unchanged delta []; recreated worktrees cannot inherit predecessor proofs even after missed removal.
    if (sent === undefined) {
      return undefined
    }
    const retained = cached?.connectionGeneration === connectionGeneration ? cached.list : undefined
    if (!retained && sent.length === 0) {
      return sent
    }
    const merged = this.dropRepublished(this.append(retained, sent), tabs)
    if (merged.length > 0) {
      this.byKey.set(key, { connectionGeneration, list: merged })
      while (this.byKey.size > MAX_LEDGER_WORKTREES) {
        const oldest = this.byKey.keys().next().value
        if (typeof oldest !== 'string') {
          break
        }
        this.byKey.delete(oldest)
      }
    }
    const unchanged =
      merged.length === sent.length && merged.every((evidence, index) => evidence === sent[index])
    return unchanged ? sent : merged
  }
}

const retainedProofs = new RetainedSurfaceEvidence(
  appendRetiredTerminalSurfaceProofs,
  dropRetirementProofsForLiveSurfaces
)
const retainedClosed = new RetainedSurfaceEvidence(
  appendClosedTerminalSurfaces,
  dropClosedSurfacesOfListedTabs
)

/** Returns the frame with every proof and closed-tab record the host has sent this client for the worktree. */
export function mergeRetainedTerminalRetirementProofs(
  environmentId: string,
  snapshot: RuntimeMobileSessionTabsResult
): RuntimeMobileSessionTabsResult {
  const key = `${environmentId}\0${snapshot.worktree}`
  if (isRemovedSnapshot(snapshot)) {
    retainedProofs.forget(key)
    retainedClosed.forget(key)
    return snapshot
  }
  const { retiredTerminalSurfaces, closedTerminalSurfaces, tabs } = snapshot
  const generation = getRuntimeEnvironmentConnectionGeneration(environmentId)
  const proofs = retainedProofs.merge(key, generation, retiredTerminalSurfaces, tabs)
  const closed = retainedClosed.merge(key, generation, closedTerminalSurfaces, tabs)
  if (proofs === retiredTerminalSurfaces && closed === closedTerminalSurfaces) {
    return snapshot
  }
  return {
    ...snapshot,
    ...(proofs ? { retiredTerminalSurfaces: proofs } : {}),
    ...(closed ? { closedTerminalSurfaces: closed } : {})
  }
}
