// Observe Antigravity's local Swarm metadata and subagent transcripts and emit child-session
// updates into Orca's shared ACP child-session pipeline.

import { stat } from 'node:fs/promises'
import { ANTIGRAVITY_CHILD_UPDATE_METHOD } from '../acp/acp-dialects/antigravity-child-sessions'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-contract'
import {
  antigravitySwarmMembersPath,
  antigravityTranscriptPath,
  emptyFileTail,
  isSafeAntigravityConversationId,
  readAppendedLines,
  readExistingSubagentSnapshots,
  resolveAntigravityBrainDir,
  seedFileTailAtEnd
} from './antigravity-brain-paths'
import {
  applyAntigravityParentDirective,
  syncAntigravitySwarmMembers,
  type DirectiveApplyContext
} from './antigravity-child-directive-handler'
import { AntigravityChildRoster, type TrackedAntigravityChild } from './antigravity-child-roster'
import {
  drainChildTranscript,
  isChildTriggerUpdate,
  parseParentTranscriptEntry,
  parseTranscriptLines
} from './antigravity-child-transcript-codec'

export { isSafeAntigravityConversationId, resolveAntigravityBrainDir }

const ACTIVE_POLL_MS = 1_000
const IDLE_SWARM_POLL_MS = 3_000
const PENDING_SPAWN_WINDOW_MS = 20_000

export type AntigravityChildObserverOptions = {
  brainDir?: string
  activePollMs?: number
  idleSwarmPollMs?: number
  maxTrackedChildren?: number
}

export function createAntigravityChildSessionObserver(
  input: Parameters<AcpChildSessionObserverFactory>[0],
  options: AntigravityChildObserverOptions = {}
):
  | (AcpChildSessionObserver & {
      readyForTest?: Promise<void>
      flushForTest?: () => Promise<void>
    })
  | null {
  const { providerSessionId, emit, now } = input
  if (!isSafeAntigravityConversationId(providerSessionId)) {
    return null
  }
  const brainDir = options.brainDir ?? resolveAntigravityBrainDir(input.launch)
  const parentTranscriptPath = antigravityTranscriptPath(brainDir, providerSessionId)
  const membersPath = antigravitySwarmMembersPath(brainDir, providerSessionId)
  const parentTail = emptyFileTail()
  const swarmState = {
    stat: { mtimeMs: 0, size: 0 },
    hasSeenSnapshot: false,
    retryPending: false
  }
  const pendingInvokeLabels: string[] = []
  const roster = new AntigravityChildRoster(providerSessionId, options.maxTrackedChildren)

  let disposed = false
  let started = input.deferred !== true
  let pendingActivate = false
  let active = false
  let pendingUntil = 0
  let polling = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const emitStatus = (child: TrackedAntigravityChild, forceStarted = false): void => {
    if (disposed) {
      return
    }
    const payload = roster.buildStatusNotification(child, forceStarted)
    if (payload) {
      emit(ANTIGRAVITY_CHILD_UPDATE_METHOD, payload)
    }
  }

  const pollChildTranscript = async (child: TrackedAntigravityChild): Promise<boolean> => {
    let drained
    try {
      drained = await drainChildTranscript(
        antigravityTranscriptPath(brainDir, child.id),
        child.id,
        child.tail,
        child.stepCursor
      )
    } catch {
      // Leave needsFinalDrain intact so the next tick retries without blocking other children.
      return false
    }
    if (disposed) {
      return false
    }
    child.stepCursor = drained.nextStepCursor
    if (drained.turnEnded !== undefined) {
      child.turnEnded = drained.turnEnded
    }
    for (const update of drained.updates) {
      emit(ANTIGRAVITY_CHILD_UPDATE_METHOD, {
        type: 'update',
        rootSessionId: providerSessionId,
        childSessionId: child.id,
        label: child.label,
        update
      })
    }
    if (drained.addedTokens > 0) {
      child.tokens += drained.addedTokens
      emitStatus(child)
    }
    if (
      child.kind === 'subagent' &&
      child.state === 'working' &&
      child.repliedToParent &&
      child.turnEnded
    ) {
      child.state = 'completed'
      emitStatus(child)
    }
    roster.refreshFinalDrain(child)
    return true
  }

  const directiveCtx: DirectiveApplyContext = {
    brainDir,
    providerSessionId,
    roster,
    pendingInvokeLabels,
    isDisposed: () => disposed,
    emitStatus,
    pollChildTranscript
  }

  const pollParentTranscript = async (): Promise<void> => {
    const lines = await readAppendedLines(parentTranscriptPath, parentTail)
    if (disposed) {
      return
    }
    for (const entry of parseTranscriptLines(lines)) {
      for (const directive of parseParentTranscriptEntry(entry)) {
        if (disposed) {
          return
        }
        await applyAntigravityParentDirective(directiveCtx, directive)
      }
    }
  }

  const schedule = (): void => {
    if (disposed || !active || !started) {
      return
    }
    clearTimer()
    const hasPendingReads =
      roster.hasActiveWork() || swarmState.retryPending || parentTail.offset < parentTail.size
    const delay =
      hasPendingReads || now() < pendingUntil
        ? (options.activePollMs ?? ACTIVE_POLL_MS)
        : roster.hasIdleSwarm()
          ? (options.idleSwarmPollMs ?? IDLE_SWARM_POLL_MS)
          : null
    if (delay === null) {
      active = false
      return
    }
    timer = setTimeout(() => {
      timer = null
      void tick()
    }, delay)
    timer.unref?.()
  }

  const tick = async (): Promise<void> => {
    if (disposed || polling || !started) {
      return
    }
    polling = true
    try {
      await seedPromise
      if (disposed) {
        return
      }
      await syncAntigravitySwarmMembers(directiveCtx, membersPath, swarmState)
      await pollParentTranscript()
      for (const child of roster.values()) {
        if (disposed) {
          return
        }
        if (roster.shouldPollTranscript(child)) {
          await pollChildTranscript(child)
        }
      }
    } catch {
      // A file can vanish or refuse a read between stat and open; the next tick retries.
    } finally {
      polling = false
      schedule()
    }
  }

  const activate = (): void => {
    if (disposed) {
      return
    }
    if (!started) {
      pendingActivate = true
      return
    }
    pendingUntil = Math.max(pendingUntil, now() + PENDING_SPAWN_WINDOW_MS)
    if (!active) {
      active = true
      void tick()
    } else if (timer !== null) {
      schedule()
    }
  }

  const seedPromise = (async () => {
    await seedFileTailAtEnd(parentTranscriptPath, parentTail)
    const priorSubagents = await readExistingSubagentSnapshots(brainDir, providerSessionId)
    if (disposed) {
      return
    }
    for (const prior of priorSubagents) {
      roster.seedRetired(prior.id, prior.label, prior.tail)
    }
    try {
      const st = await stat(membersPath)
      if (!disposed && st.isFile()) {
        activate()
      } else {
        swarmState.hasSeenSnapshot = true
      }
    } catch {
      swarmState.hasSeenSnapshot = true
    }
  })()

  return {
    observeUpdate: (update) => {
      if (isChildTriggerUpdate(update)) {
        activate()
      }
    },
    start: () => {
      if (disposed || started) {
        return
      }
      started = true
      if (pendingActivate) {
        pendingActivate = false
        activate()
      }
    },
    dispose: () => {
      disposed = true
      active = false
      clearTimer()
      roster.clear()
      pendingInvokeLabels.length = 0
    },
    readyForTest: seedPromise,
    flushForTest: async () => {
      started = true
      active = true
      await tick()
      clearTimer()
    }
  }
}

export const observeAntigravityChildSessions: AcpChildSessionObserverFactory = (input) =>
  createAntigravityChildSessionObserver(input)
