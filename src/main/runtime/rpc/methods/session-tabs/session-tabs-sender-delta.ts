import type { RuntimeCapability } from '../../../../../shared/remote-runtime/protocol/protocol-version'
import { createSessionTabsRetirementProofDelta } from './session-tabs-retirement-proof-delta'
import type { AgentSenderPublication } from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import type { RuntimeMobileSessionRetiredTerminalSurface } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  measureJsonWithinByteLimit,
  SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES,
  stripAgentSenderAssociations
} from './session-tabs-mobile-sender-budget'

type SenderCarrier = {
  worktree: string
  removed?: true
  agentSenderAssociations?: AgentSenderPublication
}
type StreamFrame = SenderCarrier & {
  retiredTerminalSurfaces?: RuntimeMobileSessionRetiredTerminalSurface[]
}

type WorktreeSenderState =
  | { key: string; status: 'delivered' | 'oversized' }
  | { key: string; status: 'deferred'; senderBytes: number }

export type SessionTabsSenderDelta = {
  applyFrame: <TFrame extends SenderCarrier>(frame: TFrame) => TFrame
  applyCensus: <TSnapshot extends SenderCarrier, TCensus extends { snapshots: TSnapshot[] }>(
    census: TCensus
  ) => TCensus
}

/** Send a worktree's sender scope once per stream revision instead of on every status tick. When a
 *  mobile bridge frame budget is active, omit sender scopes that would overflow the frame rather
 *  than letting the bridge cancel the stream; deferred scopes retry once frame size allows. */
export function createSessionTabsSenderDelta(maxFrameBytes?: number): SessionTabsSenderDelta {
  const stateByWorktree = new Map<string, WorktreeSenderState>()

  const applyFrame = <TFrame extends SenderCarrier>(frame: TFrame): TFrame => {
    const publication = frame.agentSenderAssociations
    const revision = publication?.revision
    if (frame.removed === true || !publication || !revision) {
      stateByWorktree.delete(frame.worktree)
      if (
        publication &&
        maxFrameBytes !== undefined &&
        measureJsonWithinByteLimit(frame, maxFrameBytes) === null
      ) {
        return stripAgentSenderAssociations(frame)
      }
      return frame
    }

    const key = `${revision.epoch}\0${revision.revision}`
    const previous = stateByWorktree.get(frame.worktree)
    if (previous?.key === key) {
      if (previous.status !== 'deferred' || maxFrameBytes === undefined) {
        return stripAgentSenderAssociations(frame)
      }
      const base = stripAgentSenderAssociations(frame)
      const remaining =
        maxFrameBytes - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES - previous.senderBytes
      if (measureJsonWithinByteLimit(base, remaining) !== null) {
        stateByWorktree.set(frame.worktree, { key, status: 'delivered' })
        return frame
      }
      return base
    }

    if (maxFrameBytes === undefined) {
      stateByWorktree.set(frame.worktree, { key, status: 'delivered' })
      return frame
    }

    const senderBytes = measureJsonWithinByteLimit(
      publication,
      maxFrameBytes - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES
    )
    if (senderBytes === null) {
      stateByWorktree.set(frame.worktree, { key, status: 'oversized' })
      return stripAgentSenderAssociations(frame)
    }

    const base = stripAgentSenderAssociations(frame)
    const remaining = maxFrameBytes - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES - senderBytes
    if (measureJsonWithinByteLimit(base, remaining) === null) {
      stateByWorktree.set(frame.worktree, { key, status: 'deferred', senderBytes })
      return base
    }

    stateByWorktree.set(frame.worktree, { key, status: 'delivered' })
    return frame
  }

  const applyCensus = <TSnapshot extends SenderCarrier, TCensus extends { snapshots: TSnapshot[] }>(
    census: TCensus
  ): TCensus => {
    if (maxFrameBytes === undefined) {
      return {
        ...census,
        snapshots: census.snapshots.map((snapshot) => applyFrame(snapshot))
      }
    }
    if (!census.snapshots.some((snapshot) => snapshot.agentSenderAssociations !== undefined)) {
      return census
    }
    if (measureJsonWithinByteLimit(census, maxFrameBytes) !== null) {
      for (const snapshot of census.snapshots) {
        const revision = snapshot.agentSenderAssociations?.revision
        if (snapshot.removed === true || !revision) {
          stateByWorktree.delete(snapshot.worktree)
        } else {
          stateByWorktree.set(snapshot.worktree, {
            key: `${revision.epoch}\0${revision.revision}`,
            status: 'delivered'
          })
        }
      }
      return census
    }
    return {
      ...census,
      snapshots: census.snapshots.map(stripAgentSenderAssociations)
    }
  }

  return { applyFrame, applyCensus }
}

/** Each session-tab stream's frame deltas: retirement proofs, then sender scopes. */
export function createSessionTabsStreamDelta(
  clientCapabilities: readonly RuntimeCapability[] | undefined,
  maxFrameBytes?: number
) {
  const proofs = createSessionTabsRetirementProofDelta(clientCapabilities)
  const senders = createSessionTabsSenderDelta(maxFrameBytes)
  return <TFrame extends StreamFrame>(frame: TFrame): TFrame => senders.applyFrame(proofs(frame))
}
