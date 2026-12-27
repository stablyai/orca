import type {
  AgentSenderPublication,
  AgentSenderRevision
} from '../../../../../shared/orchestration/mailbox/agent-sender-associations'
import {
  budgetSenderSnapshots,
  measureJsonWithinByteLimit,
  omitAgentSenderAssociations,
  SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES,
  stripAgentSenderAssociations
} from './session-tabs-mobile-sender-budget'

type SenderCarrier = {
  worktree: string
  removed?: true
  agentSenderAssociations?: AgentSenderPublication
  agentSenderAssociationsOmitted?: AgentSenderRevision
}

type WorktreeSenderState =
  | { key: string; status: 'delivered' }
  | { key: string; status: 'oversized'; omissionSent: boolean }
  | { key: string; status: 'deferred'; senderBytes: number; omissionSent: boolean }

export type SessionTabsSenderDelta = {
  applyFrame: <TFrame extends SenderCarrier>(frame: TFrame) => TFrame
  applyCensus: <TSnapshot extends SenderCarrier, TCensus extends { snapshots: TSnapshot[] }>(
    census: TCensus
  ) => TCensus
}

/** Send a worktree's sender scope once per stream revision instead of on every status tick. When a
 *  mobile bridge frame budget is active, omit sender scopes that would overflow the frame and stamp
 *  their omitted revision so mobile reconciles via RPC and clears stale senders if RPC also cannot
 *  deliver them; deferred scopes still retry on-stream once frame size allows. */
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
      if (maxFrameBytes === undefined || previous.status === 'delivered') {
        return stripAgentSenderAssociations(frame)
      }
      if (previous.status === 'oversized') {
        if (previous.omissionSent) {
          return stripAgentSenderAssociations(frame)
        }
        const omitted = omitAgentSenderAssociations(frame, revision, maxFrameBytes)
        if (omitted.agentSenderAssociationsOmitted !== undefined) {
          stateByWorktree.set(frame.worktree, { key, status: 'oversized', omissionSent: true })
        }
        return omitted
      }
      const base = stripAgentSenderAssociations(frame)
      const remaining =
        maxFrameBytes - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES - previous.senderBytes
      if (measureJsonWithinByteLimit(base, remaining) !== null) {
        stateByWorktree.set(frame.worktree, { key, status: 'delivered' })
        return frame
      }
      if (previous.omissionSent) {
        return base
      }
      const omitted = omitAgentSenderAssociations(base, revision, maxFrameBytes)
      if (omitted.agentSenderAssociationsOmitted !== undefined) {
        stateByWorktree.set(frame.worktree, {
          key,
          status: 'deferred',
          senderBytes: previous.senderBytes,
          omissionSent: true
        })
      }
      return omitted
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
      const omitted = omitAgentSenderAssociations(frame, revision, maxFrameBytes)
      stateByWorktree.set(frame.worktree, {
        key,
        status: 'oversized',
        omissionSent: omitted.agentSenderAssociationsOmitted !== undefined
      })
      return omitted
    }

    const base = stripAgentSenderAssociations(frame)
    const remaining = maxFrameBytes - SENDER_ASSOCIATIONS_FIELD_OVERHEAD_BYTES - senderBytes
    if (measureJsonWithinByteLimit(base, remaining) === null) {
      const omitted = omitAgentSenderAssociations(base, revision, maxFrameBytes)
      stateByWorktree.set(frame.worktree, {
        key,
        status: 'deferred',
        senderBytes,
        omissionSent: omitted.agentSenderAssociationsOmitted !== undefined
      })
      return omitted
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
    const markDelivered = (snapshot: TSnapshot): void => {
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
    // Keep the scopes that fit; an omitted one is marked on the wire and stays unmarked here so the next frame retries it.
    return budgetSenderSnapshots(census, maxFrameBytes, markDelivered)
  }

  return { applyFrame, applyCensus }
}
