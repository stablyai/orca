// Drain Antigravity child transcripts and flush queued child updates/status with pause support.

import { ANTIGRAVITY_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/antigravity-child-sessions'
import { antigravityTranscriptPath } from './antigravity-brain-paths'
import { observeAntigravityChildDependentEntry } from './antigravity-child-dependents'
import type { AntigravityChildRoster } from './antigravity-child-roster'
import {
  buildChildStatusNotification,
  hasPendingChildEmit,
  isTerminalChildState,
  shouldCompleteRepliedSubagent,
  type PendingChildEmit,
  type TrackedAntigravityChild
} from './antigravity-child-state'
import {
  drainChildTranscript,
  hydrateChildDependentsBeforeOffset
} from './antigravity-child-transcript-codec'

export { hasPendingChildEmit, type PendingChildEmit }

const MAX_FINAL_DRAIN_RETRIES = 5

export function createAntigravityChildTranscriptEmitter(deps: {
  brainDir: string
  providerSessionId: string
  roster: AntigravityChildRoster
  emit: (method: string, params: unknown) => void
  isDisposed: () => boolean
  isPaused: () => boolean
}): {
  emitStatus: (child: TrackedAntigravityChild, forceStarted?: boolean) => void
  flushPendingEmit: (child: TrackedAntigravityChild) => boolean
  flushAllPending: () => boolean
  pollChildTranscript: (child: TrackedAntigravityChild) => Promise<boolean>
} {
  const { brainDir, providerSessionId, roster, emit, isDisposed, isPaused } = deps

  const emitStatus = (child: TrackedAntigravityChild, forceStarted = false): void => {
    if (isDisposed()) {
      return
    }
    if (isPaused()) {
      child.pendingForceStarted ||= forceStarted
      return
    }
    const payload = buildChildStatusNotification(
      providerSessionId,
      child,
      forceStarted || child.pendingForceStarted
    )
    child.pendingForceStarted = false
    if (payload) {
      emit(ANTIGRAVITY_CHILD_UPDATE_METHOD, payload)
    }
  }

  const flushPendingEmit = (child: TrackedAntigravityChild): boolean => {
    if (isDisposed() || isPaused()) {
      return false
    }
    const pending = child.pendingEmit
    if (pending) {
      while (pending.index < pending.updates.length) {
        if (isDisposed() || isPaused()) {
          return false
        }
        const update = pending.updates[pending.index]
        pending.index += 1
        emit(ANTIGRAVITY_CHILD_UPDATE_METHOD, {
          type: 'update',
          rootSessionId: providerSessionId,
          childSessionId: child.id,
          label: child.label,
          update
        })
      }
      child.pendingEmit = undefined
      if (pending.turnEnded !== undefined) {
        child.turnEnded = pending.turnEnded
      }
      if (pending.addedTokens > 0) {
        child.tokens += pending.addedTokens
      }
      if (shouldCompleteRepliedSubagent(child)) {
        child.state = 'completed'
      }
      roster.refreshFinalDrain(child)
      if (isDisposed() || isPaused()) {
        return false
      }
    } else if (shouldCompleteRepliedSubagent(child)) {
      child.state = 'completed'
      roster.refreshFinalDrain(child)
    }
    emitStatus(child)
    return !isDisposed() && !isPaused()
  }

  const flushAllPending = (): boolean => {
    for (const child of roster.values()) {
      if (isDisposed() || isPaused()) {
        return false
      }
      if (hasPendingChildEmit(child) && !flushPendingEmit(child)) {
        return false
      }
    }
    return !isDisposed() && !isPaused()
  }

  const recordFinalDrainFailure = (child: TrackedAntigravityChild): void => {
    if (!isTerminalChildState(child.state) || !child.needsFinalDrain) {
      return
    }
    child.finalDrainFailures += 1
    if (child.finalDrainFailures >= MAX_FINAL_DRAIN_RETRIES) {
      child.needsFinalDrain = false
    }
  }

  const pollChildTranscript = async (child: TrackedAntigravityChild): Promise<boolean> => {
    if (isDisposed() || isPaused()) {
      return false
    }
    if (child.pendingEmit && !flushPendingEmit(child)) {
      return false
    }
    const transcriptPath = antigravityTranscriptPath(brainDir, child.id)
    if (child.dependentsHydrationEndOffset !== undefined) {
      try {
        const hydration = await hydrateChildDependentsBeforeOffset(
          transcriptPath,
          child.dependentsHydrationEndOffset,
          (entry) => observeAntigravityChildDependentEntry(child.dependents, entry)
        )
        if (isDisposed()) {
          return false
        }
        if (hydration.status !== 'hydrated') {
          recordFinalDrainFailure(child)
          return false
        }
        if (hydration.remainder.length > 0 && child.tail.remainder.length === 0) {
          child.tail.remainder = hydration.remainder
        }
        child.dependentsHydrationEndOffset = undefined
      } catch {
        recordFinalDrainFailure(child)
        return false
      }
    }
    let drained
    try {
      drained = await drainChildTranscript(
        transcriptPath,
        child.id,
        child.tail,
        child.stepCursor,
        (entry) => observeAntigravityChildDependentEntry(child.dependents, entry)
      )
    } catch {
      // Bound final-drain retries so a permanently unreadable file cannot spin active polling forever.
      recordFinalDrainFailure(child)
      return false
    }
    if (isDisposed()) {
      return false
    }
    if (drained.readStatus !== 'observed') {
      const neverExisted =
        drained.readStatus === 'missing' && child.tail.size === 0 && child.tail.mtimeMs === 0
      if (neverExisted) {
        roster.refreshFinalDrain(child)
        return !isDisposed() && !isPaused()
      }
      recordFinalDrainFailure(child)
      return false
    }
    child.finalDrainFailures = 0
    child.stepCursor = drained.nextStepCursor
    if (child.tail.offset >= child.tail.size) {
      child.needsPostReplyDrain = false
    }
    if (drained.updates.length > 0 || drained.addedTokens > 0 || drained.turnEnded !== undefined) {
      child.pendingEmit = {
        updates: drained.updates,
        index: 0,
        addedTokens: drained.addedTokens,
        turnEnded: drained.turnEnded
      }
      return flushPendingEmit(child)
    }
    if (shouldCompleteRepliedSubagent(child)) {
      child.state = 'completed'
      roster.refreshFinalDrain(child)
      emitStatus(child)
      return !isDisposed() && !isPaused()
    }
    roster.refreshFinalDrain(child)
    return !isDisposed() && !isPaused()
  }

  return { emitStatus, flushPendingEmit, flushAllPending, pollChildTranscript }
}
