// Observe Antigravity's local Swarm metadata and subagent transcripts and emit child-session
// updates into Orca's shared ACP child-session pipeline.

import { stat } from 'node:fs/promises'
import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../acp/launch/acp-launch-contract'
import {
  antigravitySwarmMembersPath,
  antigravityTranscriptPath,
  emptyFileTail,
  isSafeAntigravityConversationId,
  readExistingSubagentSnapshots,
  resolveAntigravityBrainDir,
  seedFileTailAtEnd
} from './antigravity-brain-paths'
import {
  pollAntigravityParentTranscript,
  syncAntigravitySwarmMembers,
  type DirectiveApplyContext,
  type ParentDirectiveQueue,
  type PendingInvokeLabel,
  type SwarmSyncState
} from './antigravity-child-directive-handler'
import { AntigravityChildRoster } from './antigravity-child-roster'
import { isChildTriggerUpdate } from './antigravity-child-transcript-codec'
import { createAntigravityChildTranscriptEmitter } from './antigravity-child-transcript-emitter'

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
  const swarmState: SwarmSyncState = {
    stat: { mtimeMs: 0, size: 0 },
    hasSeenSnapshot: false,
    hasBlockedMembers: false
  }
  const pendingInvokeLabels: PendingInvokeLabel[] = []
  const parentDirectiveQueue: ParentDirectiveQueue = { items: [], index: 0 }
  const roster = new AntigravityChildRoster(providerSessionId, options.maxTrackedChildren)

  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let resumeRequested = false
  let pendingActivate = false
  let active = false
  let pendingUntil = 0
  let polling = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let timerDueAt = 0

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
      timerDueAt = 0
    }
  }

  const childEmitter = createAntigravityChildTranscriptEmitter({
    brainDir,
    providerSessionId,
    roster,
    emit,
    isDisposed: () => disposed,
    isPaused: () => paused
  })

  const directiveCtx: DirectiveApplyContext = {
    brainDir,
    providerSessionId,
    roster,
    pendingInvokeLabels,
    isDisposed: () => disposed,
    isPaused: () => paused,
    emitStatus: childEmitter.emitStatus,
    pollChildTranscript: childEmitter.pollChildTranscript
  }

  const schedule = (): void => {
    if (disposed || !active || !started || paused) {
      clearTimer()
      return
    }
    const currentNow = now()
    const hasPendingReads =
      roster.hasActiveWork() ||
      (swarmState.hasBlockedMembers && roster.hasAdmissionCapacity()) ||
      parentTail.offset < parentTail.size ||
      parentDirectiveQueue.index < parentDirectiveQueue.items.length
    const delay =
      hasPendingReads || currentNow < pendingUntil
        ? (options.activePollMs ?? ACTIVE_POLL_MS)
        : roster.hasIdleSwarm()
          ? (options.idleSwarmPollMs ?? IDLE_SWARM_POLL_MS)
          : null
    if (delay === null) {
      clearTimer()
      active = false
      return
    }
    const nextDueAt = currentNow + delay
    // Never push an already-armed timer further out; only shorten a slower idle poll timer.
    if (timer !== null && timerDueAt <= nextDueAt) {
      return
    }
    clearTimer()
    timerDueAt = nextDueAt
    timer = setTimeout(() => {
      timer = null
      timerDueAt = 0
      void tick()
    }, delay)
    timer.unref?.()
  }

  const tick = async (): Promise<void> => {
    if (disposed || polling || !started || paused) {
      return
    }
    polling = true
    resumeRequested = false
    try {
      await seedPromise
      if (!childEmitter.flushAllPending()) {
        return
      }
      await syncAntigravitySwarmMembers(directiveCtx, membersPath, swarmState)
      if (disposed || paused) {
        return
      }
      await pollAntigravityParentTranscript(
        directiveCtx,
        parentTranscriptPath,
        parentTail,
        parentDirectiveQueue
      )
      if (disposed || paused) {
        return
      }
      for (const child of roster.values()) {
        if (disposed || paused) {
          return
        }
        if (roster.shouldPollTranscript(child)) {
          await childEmitter.pollChildTranscript(child)
        }
      }
    } catch {
      // A file can vanish or refuse a read between stat and open; the next tick retries.
    } finally {
      polling = false
      if (resumeRequested && !disposed && !paused && started && active) {
        resumeRequested = false
        queueMicrotask(() => {
          void tick()
        })
      } else {
        schedule()
      }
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
      if (!paused) {
        void tick()
      }
    } else if (!paused && timer !== null) {
      schedule()
    }
  }

  const pause = (): void => {
    if (disposed || paused) {
      return
    }
    paused = true
    resumeRequested = false
    clearTimer()
  }

  const resume = (): void => {
    if (disposed || !paused) {
      return
    }
    paused = false
    if (!started) {
      return
    }
    if (pendingActivate) {
      pendingActivate = false
      activate()
      return
    }
    if (active) {
      if (polling) {
        resumeRequested = true
      } else {
        clearTimer()
        void tick()
      }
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
    pause,
    resume,
    dispose: () => {
      disposed = true
      paused = false
      active = false
      resumeRequested = false
      clearTimer()
      roster.clear()
      pendingInvokeLabels.length = 0
      parentDirectiveQueue.items = []
      parentDirectiveQueue.index = 0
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
