import type { StructuredAgentSessionEndedEvent } from '../providers/structured-agent-session-adapter'

export type StructuredAgentSessionStopVerdict = {
  rootGone: boolean
  workloadExited?: boolean
  deathEvidenceKind?: 'kill-delivered'
}

export type WorkspaceChildIdentityFields = {
  readonly pid?: number
  readonly pgid?: number
}

export type WorkspaceChildPublishedHandle = {
  sessionId: string
  fence: number
  generation: string
  pid: number
  pgid: number
}

export type WorkspaceChildExitProof = {
  sessionId: string
  fence: number
  generation: string
  rootExited: boolean
  workloadExited: boolean
  deathEvidenceKind?: string | null
  outcomeLost?: boolean
  recordedAt?: number
}

export type WorkspaceChildLifecycleHooks = {
  /** Persist verified workspace child exit proofs to orchestration DB on async exit. */
  onWorkspaceChildExit?: (proof: WorkspaceChildExitProof) => void
  onWorkspaceChildPublished?: (handle: WorkspaceChildPublishedHandle) => void
}

export type StructuredAgentSessionCloseObservation = Pick<
  StructuredAgentSessionEndedEvent,
  'processExit' | 'deathEvidenceKind' | 'inheritedPipeOnly' | 'pgid' | 'descendantPids'
>

export function closeObservationFromProcessResult(input: {
  closeResult?: {
    root: 'live' | 'unverifiable' | 'exited'
    tree: 'live' | 'unverifiable' | 'exited' | null
    killDelivered?: true
    pgid?: number
    descendantPids?: readonly number[]
    inheritedPipeOnly?: boolean
  } | null
  lastCloseResult?: {
    root: 'live' | 'unverifiable' | 'exited'
    tree: 'live' | 'unverifiable' | 'exited' | null
    killDelivered?: true
    pgid?: number
    descendantPids?: readonly number[]
    inheritedPipeOnly?: boolean
  } | null
  pid?: number
  root?: 'live' | 'unverifiable' | 'exited'
  workload?: 'live' | 'unverifiable' | 'exited'
  killDelivered?: boolean
  pgid?: number
  descendantPids?: readonly number[]
  inheritedPipeOnly?: boolean
}): StructuredAgentSessionCloseObservation {
  const res = input.closeResult ?? input.lastCloseResult
  const root = res?.root ?? input.root ?? 'unverifiable'
  const workload = res?.tree ?? input.workload ?? 'unverifiable'
  const pgid =
    res?.pgid ??
    input.pgid ??
    (typeof input.pid === 'number' && input.pid > 0 ? input.pid : undefined)
  const pids = res?.descendantPids?.length
    ? res.descendantPids
    : input.descendantPids?.length
      ? input.descendantPids
      : pgid !== undefined
        ? [pgid]
        : undefined
  const inheritedPipeOnly =
    res?.inheritedPipeOnly ??
    input.inheritedPipeOnly ??
    (workload !== 'exited' || (pgid === undefined && !pids?.length))
  return {
    processExit: { root, workload },
    inheritedPipeOnly,
    ...(pgid !== undefined ? { pgid } : {}),
    ...(pids?.length ? { descendantPids: pids } : {}),
    ...((res?.killDelivered || input.killDelivered) && root !== 'exited'
      ? { deathEvidenceKind: 'kill-delivered' as const }
      : {})
  }
}

export class StructuredAgentSessionExitObservation {
  heldSends?: ReadonlySet<string>
  observedAt?: number
  /** The root process is gone, though its output may still be draining. */
  rootExited?: true
  close?: StructuredAgentSessionCloseObservation

  record = (
    heldSends?: ReadonlySet<string>,
    observedAt?: number,
    close?: StructuredAgentSessionCloseObservation
  ): void => {
    this.heldSends ??= heldSends && new Set(heldSends)
    this.observedAt ??= observedAt
    this.close ??= close
  }
}

/** The first spontaneous root exit the adapter observed for this sink's acquisition, taken where
 *  the adapter sees it, before output drain, cleanup or host serialization can delay it. The
 *  listener's own clock times it, so adapter and host clocks never mix. */
export class StructuredAgentSessionRootExitReceipt {
  observed = false
  private readonly listeners = new Set<() => void>()

  observe = (): void => {
    if (this.observed) {
      return
    }
    this.observed = true
    const listeners = [...this.listeners]
    this.listeners.clear()
    for (const listener of listeners) {
      listener()
    }
  }

  /** Replays an exit already observed; the returned call stops listening. */
  listen = (listener: () => void): (() => void) => {
    if (this.observed) {
      listener()
      return () => {}
    }
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
}
