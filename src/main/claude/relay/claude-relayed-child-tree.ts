import type { DescendantTreeVerdict } from '../../pty/process-retirement/pty-descendant-exit-verification'
import type { ClaudeChildTreeReaper } from '../child-process/claude-agent-sdk-exit-proof'
import {
  closeObservationFromProcessResult,
  type StructuredAgentSessionCloseObservation
} from '../../native-chat/agent-session-wire/termination/structured-agent-session-exit-observation'

export type ClaudeChildExitVerdict = {
  root: DescendantTreeVerdict
  tree: DescendantTreeVerdict
  processless?: boolean
  killDelivered?: true
  outcomeLost?: true
  pgid?: number
  descendantPids?: readonly number[]
  inheritedPipeOnly?: boolean
}

export function claudeExitVerdictTreeFields(
  child: { pid?: number },
  tree: Pick<ClaudeChildTreeReaper, 'treeVerdict' | 'descendantPids'>,
  managed: {
    lastCloseResult?: {
      pgid?: number
      descendantPids?: readonly number[]
      inheritedPipeOnly?: boolean
    } | null
  }
): { pgid?: number; descendantPids?: readonly number[]; inheritedPipeOnly: boolean } {
  const pid = typeof child.pid === 'number' && child.pid > 0 ? child.pid : undefined
  const treePids = tree.descendantPids?.()
  const descendantPids = managed.lastCloseResult?.descendantPids?.length
    ? managed.lastCloseResult.descendantPids
    : treePids?.length
      ? treePids
      : pid !== undefined
        ? [pid]
        : undefined
  const pgid = managed.lastCloseResult?.pgid ?? pid
  return {
    ...(pgid !== undefined ? { pgid } : {}),
    ...(descendantPids?.length ? { descendantPids } : {}),
    inheritedPipeOnly: managed.lastCloseResult?.inheritedPipeOnly ?? tree.treeVerdict !== 'exited'
  }
}

export function claudeCloseObservation(connection: {
  pid?: number
  exitVerdict: {
    root: 'live' | 'unverifiable' | 'exited'
    tree: 'live' | 'unverifiable' | 'exited'
    killDelivered?: true
    pgid?: number
    descendantPids?: readonly number[]
    inheritedPipeOnly?: boolean
  }
}): StructuredAgentSessionCloseObservation {
  const v = connection.exitVerdict
  return closeObservationFromProcessResult({
    pid: connection.pid,
    root: v.root,
    workload: v.tree,
    killDelivered: v.killDelivered,
    pgid: v.pgid,
    descendantPids: v.descendantPids,
    inheritedPipeOnly: v.inheritedPipeOnly
  })
}

export function dispatchClaudeClosedEnded<TEvent>(
  ended: TEvent,
  translator: { handle(event: TEvent): void; dispose(): void } | null | undefined,
  deliver: (event: TEvent) => void,
  onCallbackError: (error: unknown) => void
): void {
  try {
    try {
      translator?.handle(ended)
    } catch (error) {
      onCallbackError(error)
    }
    deliver(ended)
  } finally {
    translator?.dispose()
  }
}

export function claudeClosedEndedEvent(input: {
  sessionId: string
  fence: number
  acquisitionGeneration?: string
  closeObs: StructuredAgentSessionCloseObservation
  killDelivered: boolean
  outcomeLost: boolean
  observedAt: number
}) {
  return {
    ...input.closeObs,
    type: 'ended' as const,
    sessionId: input.sessionId,
    reason: 'claude session closed',
    cause: 'requested-close' as const,
    ...(input.killDelivered ? { deathEvidenceKind: 'kill-delivered' as const } : {}),
    ...(input.outcomeLost ? { outcomeLost: true as const } : {}),
    fence: input.fence,
    ...(input.acquisitionGeneration !== undefined
      ? { acquisitionGeneration: input.acquisitionGeneration }
      : {}),
    observedAt: input.observedAt
  }
}

/** The daemon reaps a relayed agent's group and proves its exit; nothing here walks or signals it. */
export function relayedClaudeChildTree(exited: () => boolean, pid?: number): ClaudeChildTreeReaper {
  return {
    capture: () => Promise.resolve(),
    reap: () => Promise.resolve(exited() ? 'exited' : 'live'),
    descendantPids: () => (typeof pid === 'number' && pid > 0 ? [pid] : []),
    get treeVerdict() {
      return exited() ? 'exited' : 'live'
    },
    forcedReapAttempted: false
  }
}
