// Observe Antigravity's local Swarm metadata and subagent transcripts and emit child-session
// updates into Orca's shared ACP child-session pipeline.

import type {
  AcpChildSessionObserver,
  AcpChildSessionObserverFactory
} from '../../acp/launch/acp-launch-contract'
import {
  antigravitySwarmMembersPath,
  antigravityTranscriptPath,
  emptyFileTail,
  isSafeAntigravityConversationId,
  resolveAntigravityBrainDir
} from '../transcripts/antigravity-brain-paths'
import {
  runAntigravityChildPollTick,
  seedAntigravityObserverState,
  type DirectiveApplyContext,
  type ParentDirectiveQueue,
  type SwarmSyncState
} from './antigravity-child-directive-handler'
import { createParentInbox } from './antigravity-parent-inbox'
import { AntigravityChildRoster } from './antigravity-child-roster'
import { isChildTriggerUpdate } from './antigravity-child-transcript-codec'
import { createAntigravityChildTranscriptEmitter } from './antigravity-child-transcript-emitter'
import { readParentTranscriptWatermark } from './antigravity-swarm-kill-reconciliation'

export { isSafeAntigravityConversationId }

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
  const parentDirectiveQueue: ParentDirectiveQueue = { items: [], index: 0 }
  const roster = new AntigravityChildRoster(providerSessionId, options.maxTrackedChildren)

  let disposed = false
  let started = input.deferred !== true
  let paused = false
  let resumeRequested = false
  let pendingActivate = false
  let active = false
  let pendingUntil = 0
  let activePoll: Promise<void> | null = null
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
    isPaused: () => paused,
    isParentTurnOpen: input.isParentTurnOpen
  })

  const directiveCtx: DirectiveApplyContext = {
    brainDir,
    providerSessionId,
    roster,
    pendingInvokeLabels: [],
    readParentStopAllWatermark: () =>
      readParentTranscriptWatermark(parentTranscriptPath, parentTail),
    isDisposed: () => disposed,
    isPaused: () => paused,
    emitStatus: childEmitter.emitStatus,
    pollChildTranscript: childEmitter.pollChildTranscript
  }

  const inbox = createParentInbox(directiveCtx, input.isParentTurnOpen)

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
        : roster.hasChildInState('swarm', 'idle')
          ? (options.idleSwarmPollMs ?? IDLE_SWARM_POLL_MS)
          : null
    if (delay === null) {
      inbox.close()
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
      void runPoll()
    }, delay)
    timer.unref?.()
  }

  const runPoll = async (): Promise<void> => {
    if (disposed || !started || paused) {
      return
    }
    if (activePoll) {
      resumeRequested = true
      return
    }
    resumeRequested = false
    activePoll = (async () => {
      try {
        await seedPromise
        if (disposed || paused) {
          return
        }
        await runAntigravityChildPollTick(
          directiveCtx,
          membersPath,
          swarmState,
          parentTranscriptPath,
          parentTail,
          parentDirectiveQueue,
          childEmitter.flushAllPending,
          inbox.reconcile
        )
      } catch {
        // A file can vanish or refuse a read between stat and open; the next tick retries.
      } finally {
        activePoll = null
        if (!disposed && !paused && started && resumeRequested && active) {
          resumeRequested = false
          queueMicrotask(() => void runPoll())
        } else {
          schedule()
        }
      }
    })()
    await activePoll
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
        void runPoll()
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
    inbox.close()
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
      if (activePoll) {
        resumeRequested = true
      } else {
        clearTimer()
        void runPoll()
      }
    }
  }

  const seedPromise = seedAntigravityObserverState(
    directiveCtx,
    parentTranscriptPath,
    parentTail,
    membersPath,
    swarmState,
    activate
  )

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
      paused = active = resumeRequested = false
      clearTimer()
      inbox.close()
      roster.clear()
      directiveCtx.pendingInvokeLabels.length = 0
      parentDirectiveQueue.items = []
      parentDirectiveQueue.index = 0
    },
    readyForTest: seedPromise,
    flushForTest: async () => {
      started = true
      active = true
      while (activePoll) {
        await activePoll
      }
      await runPoll()
      clearTimer()
    }
  }
}

export const observeAntigravityChildSessions: AcpChildSessionObserverFactory = (input) =>
  createAntigravityChildSessionObserver(input)
