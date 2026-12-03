// Bounded roster of active Antigravity child sessions with retired transcript cursors for wakeups.

import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'
import {
  emptyFileTail,
  isSafeAntigravityConversationId,
  type FileTail
} from './antigravity-brain-paths'
import { hasPendingChildEmit, type PendingChildEmit } from './antigravity-child-transcript-emitter'

const DEFAULT_MAX_TRACKED_CHILDREN = 64
const MAX_RETIRED_CURSORS = 256

type RetiredCursor = {
  tail: FileTail
  stepCursor: number
  tokens: number
  label: string
}

export type TrackedAntigravityChild = {
  id: string
  kind: 'swarm' | 'subagent'
  label: string
  state: NativeChatSubagentState
  tokens: number
  reportedState?: NativeChatSubagentState
  reportedLabel?: string
  reportedTokens?: number
  startedReported: boolean
  repliedToParent: boolean
  needsPostReplyDrain: boolean
  turnEnded: boolean
  needsFinalDrain: boolean
  pendingEmit?: PendingChildEmit
  pendingForceStarted: boolean
  tail: FileTail
  stepCursor: number
}

export const isTerminalChildState = (state: NativeChatSubagentState): boolean =>
  state !== 'working' && state !== 'idle'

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
      pendingForceStarted: false,
      tail: retired?.tail ?? emptyFileTail(),
      stepCursor: retired?.stepCursor ?? 0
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
    this.retiredCursors.set(id, { tail, stepCursor: 0, tokens: 0, label })
    if (this.retiredCursors.size > MAX_RETIRED_CURSORS) {
      const oldest = this.retiredCursors.keys().next().value
      if (oldest !== undefined) {
        this.retiredCursors.delete(oldest)
      }
    }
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
    member: {
      id: string
      label: string
      state: NativeChatSubagentState
    },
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
    const child = this.ensure(member.id, 'swarm', member.label, member.state)
    if (!child) {
      return { kind: 'blocked' }
    }
    const becameTerminal =
      (!hadChild && isTerminalChildState(member.state)) ||
      (prevState !== undefined &&
        !isTerminalChildState(prevState) &&
        isTerminalChildState(member.state))
    const restarted =
      prevState !== undefined && isTerminalChildState(prevState) && member.state === 'working'
    child.state = member.state
    if (becameTerminal) {
      child.needsFinalDrain = true
    } else if (restarted) {
      child.needsFinalDrain = false
    }
    return { kind: 'synced', child, becameTerminal, restarted }
  }

  shouldPollTranscript(child: TrackedAntigravityChild): boolean {
    return !isTerminalChildState(child.state) || child.needsFinalDrain
  }

  resetForWork(child: TrackedAntigravityChild): void {
    child.repliedToParent = false
    child.needsPostReplyDrain = false
    child.turnEnded = false
    child.needsFinalDrain = false
    child.state = 'working'
  }

  markCompleted(child: TrackedAntigravityChild, drained = true): void {
    child.state = 'completed'
    child.needsFinalDrain = !drained || child.tail.offset < child.tail.size
  }

  refreshFinalDrain(child: TrackedAntigravityChild): void {
    child.needsFinalDrain = isTerminalChildState(child.state) && child.tail.offset < child.tail.size
  }

  hasAdmissionCapacity(): boolean {
    if (this.maxTracked <= 0) {
      return false
    }
    if (this.children.size < this.maxTracked) {
      return true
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

  hasIdleSwarm(): boolean {
    for (const child of this.children.values()) {
      if (child.kind === 'swarm' && child.state === 'idle') {
        return true
      }
    }
    return false
  }

  stopVanishedSwarmMembers(presentIds: ReadonlySet<string>): TrackedAntigravityChild[] {
    const vanished: TrackedAntigravityChild[] = []
    for (const child of this.children.values()) {
      if (
        child.kind === 'swarm' &&
        !isTerminalChildState(child.state) &&
        !presentIds.has(child.id)
      ) {
        child.state = 'stopped'
        child.needsFinalDrain = true
        vanished.push(child)
      }
    }
    return vanished
  }

  buildStatusNotification(
    child: TrackedAntigravityChild,
    forceStarted = false
  ): Record<string, unknown> | null {
    const unchanged =
      child.reportedState === child.state &&
      child.reportedLabel === child.label &&
      (child.tokens === 0 || child.reportedTokens === child.tokens)
    if (unchanged && !forceStarted) {
      return null
    }
    const started = forceStarted || (!child.startedReported && child.state === 'working')
    child.startedReported ||= started
    child.reportedState = child.state
    child.reportedLabel = child.label
    child.reportedTokens = child.tokens
    return {
      type: 'status',
      rootSessionId: this.rootSessionId,
      childSessionId: child.id,
      label: child.label,
      state: child.state,
      ...(started ? { started: true } : {}),
      ...(child.tokens > 0 ? { tokens: child.tokens } : {})
    }
  }

  stopWorkingSubagents(onlyIds?: ReadonlySet<string>): TrackedAntigravityChild[] {
    const stopped: TrackedAntigravityChild[] = []
    for (const child of this.children.values()) {
      if (
        child.kind === 'subagent' &&
        child.state === 'working' &&
        (!onlyIds || onlyIds.has(child.id))
      ) {
        child.state = 'stopped'
        child.needsFinalDrain = true
        stopped.push(child)
      }
    }
    return stopped
  }

  clear(): void {
    this.children.clear()
    this.retiredCursors.clear()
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
      this.retiredCursors.delete(id)
      this.retiredCursors.set(id, {
        tail: candidate.tail,
        stepCursor: candidate.stepCursor,
        tokens: candidate.tokens,
        label: candidate.label
      })
      if (this.retiredCursors.size > MAX_RETIRED_CURSORS) {
        const oldest = this.retiredCursors.keys().next().value
        if (oldest !== undefined) {
          this.retiredCursors.delete(oldest)
        }
      }
      return true
    }
    return false
  }
}
