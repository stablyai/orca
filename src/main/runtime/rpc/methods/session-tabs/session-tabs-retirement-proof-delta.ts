import { SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY } from '../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import type {
  RuntimeMobileSessionClosedTerminalSurface,
  RuntimeMobileSessionRetiredTerminalSurface
} from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  closedSurfaceKey,
  retirementProofKey
} from '../../../../../shared/workspace-layout/terminal-surfaces/terminal-retirement-proof-ledger'

type ProofCarrier = {
  worktree: string
  removed?: true
  retiredTerminalSurfaces?: RuntimeMobileSessionRetiredTerminalSurface[]
  closedTerminalSurfaces?: RuntimeMobileSessionClosedTerminalSurface[]
}

export type SessionTabsRetirementProofDelta = <TFrame extends ProofCarrier>(frame: TFrame) => TFrame

/** One list's entries not sent yet: [] means nothing new, while an omitted list clears client state. */
function createUnsentEntries<Entry>(keyOf: (entry: Entry) => string) {
  const sentByWorktree = new Map<string, Set<string>>()
  return (worktree: string, entries: Entry[] | undefined): Entry[] | undefined => {
    if (entries === undefined) {
      sentByWorktree.delete(worktree)
      return undefined
    }
    const sent = sentByWorktree.get(worktree)
    // Track current membership so a removed entry is sent again if it returns.
    sentByWorktree.set(worktree, new Set(entries.map(keyOf)))
    return sent ? entries.filter((entry) => !sent.has(keyOf(entry))) : entries
  }
}

/** Send each proof once per capable stream instead of up to 64 on every title tick; legacy clients retain full lists. */
export function createSessionTabsRetirementProofDelta(
  clientCapabilities: readonly RuntimeCapability[] | undefined
): SessionTabsRetirementProofDelta {
  if (!clientCapabilities?.includes(SESSION_TABS_RETIREMENT_PROOF_DELTA_RUNTIME_CAPABILITY)) {
    return (frame) => frame
  }
  const unsentProofs = createUnsentEntries(retirementProofKey)
  const unsentClosed = createUnsentEntries(closedSurfaceKey)
  return <TFrame extends ProofCarrier>(frame: TFrame): TFrame => {
    const removed = frame.removed === true
    const proofs = unsentProofs(frame.worktree, removed ? undefined : frame.retiredTerminalSurfaces)
    const closed = unsentClosed(frame.worktree, removed ? undefined : frame.closedTerminalSurfaces)
    if (!proofs && !closed) {
      return frame
    }
    return {
      ...frame,
      ...(proofs ? { retiredTerminalSurfaces: proofs } : {}),
      ...(closed ? { closedTerminalSurfaces: closed } : {})
    }
  }
}
