// Bounded roster of active Antigravity child sessions with retired transcript cursors for wakeups.

import type { NativeChatSubagentState } from '../../../shared/native-chat/native-chat-types'
import {
  emptyFileTail,
  isSafeAntigravityConversationId,
  type FileTail
} from '../transcripts/antigravity-brain-paths'
import {
  clearAntigravityChildDependents,
  createAntigravityChildDependents
} from './antigravity-child-dependents'
import {
  hasPendingChildEmit,
  isTerminalChildState,
  type TrackedAntigravityChild
} from './antigravity-child-state'

export { isTerminalChildState, type TrackedAntigravityChild }

const DEFAULT_MAX_TRACKED_CHILDREN = 64
const MAX_RETIRED_CURSORS = 256

type RetiredCursor = {
  tail: FileTail
  stepCursor: number
  tokens: number
  label: string
  lastNoticeAt?: number
}

export class AntigravityChildRoster {
  private readonly children = new Map<string, TrackedAntigravityChild>()
  private readonly retiredCursors = new Map<string, RetiredCursor>()

  constructor(
    private readonly rootSessionId: string,
    private readonly maxTracked = DEFAULT_MAX_TRACKED_CHILDREN
  ) {}

  get(id: string): TrackedAntigravityChild | undefined {
    return this.children.get(id)
  }

  has(id: string): boolean {
    return this.children.has(id)
  }

  values(): IterableIterator<TrackedAntigravityChild> {
    return this.children.values()
  }

  ensure(
    id: string,
    kind: 'swarm' | 'subagent',
    label: string,
    state: NativeChatSubagentState
  ): TrackedAntigravityChild | null {
    if (!isSafeAntigravityConversationId(id) || id === this.rootSessionId) {
      return null
    }
    const existing = this.children.get(id)
    if (existing) {
      existing.label = label
      return existing
    }
    if (this.children.size >= this.maxTracked && !this.evictOldestTerminal()) {
      return null
    }
    const retired = this.retiredCursors.get(id)
    this.retiredCursors.delete(id)
    const created: TrackedAntigravityChild = {
      id,
      kind,
      label,
      state,
      tokens: retired?.tokens ?? 0,
      startedReported: retired !== undefined,
      repliedToParent: false,
      needsPostReplyDrain: false,
      turnEnded: false,
      needsFinalDrain: false,
      finalDrainFailures: 0,
      pendingForceStarted: false,
      lastNoticeAt: retired?.lastNoticeAt,
      tail: retired?.tail ?? emptyFileTail(),
      stepCursor: retired?.stepCursor ?? 0,
      dependents: createAntigravityChildDependents()
    }
    this.children.set(id, created)
    return created
  }

  seedRetired(id: string, label: string, tail: FileTail): void {
    if (
      !isSafeAntigravityConversationId(id) ||
      id === this.rootSessionId ||
      this.children.has(id) ||
      this.retiredCursors.has(id)
    ) {
      return
    }
    this.rememberRetired(id, { tail, stepCursor: 0, tokens: 0, label })
  }

  reopenSubagent(id: string): TrackedAntigravityChild | null {
    const existing = this.children.get(id)
    if (existing) {
      return existing.kind === 'subagent' ? existing : null
    }
    const retired = this.retiredCursors.get(id)
    // Start in 'completed' so the caller sees a non-working child and emits a restart status.
    return retired ? this.ensure(id, 'subagent', retired.label, 'completed') : null
  }

  syncSwarmMember(
    member: { id: string; label: string; state: NativeChatSubagentState },
    ignoreNewStopped: boolean
  ):
    | { kind: 'ignored' }
    | { kind: 'blocked' }
    | {
        kind: 'synced'
        child: TrackedAntigravityChild
        becameTerminal: boolean
        restarted: boolean
      } {
    if (!isSafeAntigravityConversationId(member.id) || member.id === this.rootSessionId) {
      return { kind: 'ignored' }
    }
    const hadChild = this.children.has(member.id)
    if (ignoreNewStopped && member.state === 'stopped' && !hadChild) {
      return { kind: 'ignored' }
    }
    const prevState = this.children.get(member.id)?.state
    const reattached = ignoreNewStopped && this.retiredCursors.has(member.id)
    const child = this.ensure(member.id, 'swarm', member.label, member.state)
    if (!child) {
      return { kind: 'blocked' }
    }
    const becameTerminal =
      (!hadChild && isTerminalChildState(member.state)) ||
      (prevState !== undefined &&
        !isTerminalChildState(prevState) &&
        isTerminalChildState(member.state))
    // A first live sight is a new run too: the run a previous attachment saw has already been settled.
    const restarted =
      (prevState === undefined || isTerminalChildState(prevState)) &&
      !isTerminalChildState(member.state)
    if (member.state !== 'working') {
      child.parkedUntilOffset = undefined
    } else if (reattached) {
      child.parkedUntilOffset = child.tail.offset
    }
    child.state = child.parkedUntilOffset === undefined ? member.state : 'idle'
    if (becameTerminal) {
      child.needsFinalDrain = true
      child.finalDrainFailures = 0
    } else if (restarted) {
      child.needsFinalDrain = false
      child.finalDrainFailures = 0
    }
    return { kind: 'synced', child, becameTerminal, restarted }
  }

  shouldPollTranscript(child: TrackedAntigravityChild): boolean {
    return !isTerminalChildState(child.state) || child.needsFinalDrain
  }

  resetForWork(child: TrackedAntigravityChild): void {
    if (isTerminalChildState(child.state)) {
      clearAntigravityChildDependents(child.dependents)
    }
    child.repliedToParent = false
    child.needsPostReplyDrain = false
    child.turnEnded = false
    child.needsFinalDrain = false
    child.finalDrainFailures = 0
    child.state = 'working'
  }

  markCompleted(child: TrackedAntigravityChild, drained = true): void {
    child.state = 'completed'
    clearAntigravityChildDependents(child.dependents)
    child.finalDrainFailures = 0
    child.needsFinalDrain = !drained || child.tail.offset < child.tail.size
  }

  markFailed(child: TrackedAntigravityChild, error?: string): void {
    child.state = 'failed'
    clearAntigravityChildDependents(child.dependents)
    child.error = error
    child.finalDrainFailures = 0
    child.needsFinalDrain = true
  }

  refreshFinalDrain(child: TrackedAntigravityChild): void {
    child.needsFinalDrain = isTerminalChildState(child.state) && child.tail.offset < child.tail.size
  }

  hasAdmissionCapacity(): boolean {
    if (this.maxTracked <= 0 || this.children.size < this.maxTracked) {
      return this.maxTracked > 0
    }
    for (const candidate of this.children.values()) {
      if (this.isEvictable(candidate)) {
        return true
      }
    }
    return false
  }

  hasActiveWork(): boolean {
    for (const child of this.children.values()) {
      if (
        child.state === 'working' ||
        child.needsFinalDrain ||
        hasPendingChildEmit(child) ||
        (!isTerminalChildState(child.state) && child.tail.offset < child.tail.size)
      ) {
        return true
      }
    }
    return false
  }

  hasChildInState(kind: TrackedAntigravityChild['kind'], state: NativeChatSubagentState): boolean {
    for (const child of this.children.values()) {
      if (child.kind === kind && child.state === state) {
        return true
      }
    }
    return false
  }

  stopVanishedSwarmMembers(presentIds: ReadonlySet<string>): TrackedAntigravityChild[] {
    return this.stopMatching(
      (child) =>
        child.kind === 'swarm' && !isTerminalChildState(child.state) && !presentIds.has(child.id)
    )
  }

  // manage_subagents kill targets any subagent conversation, Swarm members included.
  stopWorkingSubagents(
    onlyIds?: ReadonlySet<string>,
    stopAllOffset?: number,
    noticeTime?: number,
    keepSwarm = false
  ): TrackedAntigravityChild[] {
    return this.stopMatching(
      (child) =>
        (!onlyIds || onlyIds.has(child.id)) &&
        (child.kind === 'swarm'
          ? !keepSwarm &&
            noticeTime === undefined &&
            !isTerminalChildState(child.state) &&
            (onlyIds !== undefined ||
              child.stopAllFenceOffset === undefined ||
              (stopAllOffset !== undefined && stopAllOffset > child.stopAllFenceOffset))
          : child.state === 'working' &&
            (noticeTime === undefined || (child.workStartedAt ?? 0) <= noticeTime))
    )
  }

  stopSwarmChild(id: string): TrackedAntigravityChild | null {
    const child = this.children.get(id)
    if (!child || child.kind !== 'swarm' || isTerminalChildState(child.state)) {
      return null
    }
    this.markStopped(child)
    return child
  }

  clear(): void {
    this.children.clear()
    this.retiredCursors.clear()
  }

  private markStopped(child: TrackedAntigravityChild): void {
    child.state = 'stopped'
    clearAntigravityChildDependents(child.dependents)
    child.parkedUntilOffset = undefined
    child.needsFinalDrain = true
    child.finalDrainFailures = 0
  }

  private stopMatching(
    matches: (child: TrackedAntigravityChild) => boolean
  ): TrackedAntigravityChild[] {
    const stopped: TrackedAntigravityChild[] = []
    for (const child of this.children.values()) {
      if (matches(child)) {
        this.markStopped(child)
        stopped.push(child)
      }
    }
    return stopped
  }

  private rememberRetired(id: string, cursor: RetiredCursor): void {
    this.retiredCursors.delete(id)
    this.retiredCursors.set(id, cursor)
    if (this.retiredCursors.size > MAX_RETIRED_CURSORS) {
      const oldest = this.retiredCursors.keys().next().value
      if (oldest !== undefined) {
        this.retiredCursors.delete(oldest)
      }
    }
  }

  private isEvictable(candidate: TrackedAntigravityChild): boolean {
    return (
      isTerminalChildState(candidate.state) &&
      !candidate.needsFinalDrain &&
      !hasPendingChildEmit(candidate)
    )
  }

  private evictOldestTerminal(): boolean {
    for (const [id, candidate] of this.children) {
      if (!this.isEvictable(candidate)) {
        continue
      }
      this.children.delete(id)
      this.rememberRetired(id, {
        tail: candidate.tail,
        stepCursor: candidate.stepCursor,
        tokens: candidate.tokens,
        label: candidate.label,
        lastNoticeAt: candidate.lastNoticeAt
      })
      return true
    }
    return false
  }
}
