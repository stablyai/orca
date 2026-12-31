// Observe Antigravity's local Swarm metadata and subagent transcripts and emit child-session
// updates into Orca's shared ACP child-session pipeline.

import {
  createTranscriptNativeWatcher,
  type TranscriptNativeWatcher
} from '#shared/agent-hook-listener/transcripts/transcript-native-watcher'
import { isUncBrowsePath } from '#shared/file-access/host-browse-paths'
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
import {
  createSubagentKillWatch,
  readParentTranscriptWatermark,
  stopKilledSwarmChildren
} from './antigravity-swarm-kill-reconciliation'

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

function createPollTimer(onPoll: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let dueAt = 0
  function clear(): void {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
  }

  return {
    clear,
    armed: () => timer !== undefined,
    arm(now: number, delay: number) {
      // Activity may shorten an idle poll but cannot postpone it.
      if (timer !== undefined && dueAt <= now + delay) {
        return
      }
      clear()
      dueAt = now + delay
      timer = setTimeout(() => {
        timer = undefined
        onPoll()
      }, delay)
      timer.unref?.()
    }
  }
}

function createCommandWatch(path: string, onDirty: () => void) {
  let watcher: TranscriptNativeWatcher | undefined
  let dirty = false

  const changed = (): void => {
    if (watcher && !dirty) {
      dirty = true
      onDirty()
    }
  }

  return {
    live: () => Boolean(watcher),
    dirty: () => dirty,
    needsRetry: (queue: ParentDirectiveQueue) =>
      watcher && (watcher.needsRebind() || queue.unavailable),
    invalidate: () => watcher?.invalidate(),
    setLive(live: boolean) {
      if (live === Boolean(watcher)) {
        return false
      }
      watcher?.dispose()
      watcher = live
        ? createTranscriptNativeWatcher(path, changed, changed, { watchParent: false })
        : undefined
      dirty = live
      return true
    },
    beforeRead() {
      dirty = false
      if (watcher && !isUncBrowsePath(path)) {
        watcher.bind()
      }
    }
  }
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
  let killWatchRequested = false
  let pendingActivate = false
  let active = false
  let pendingUntil = 0
  let lastTurnId: string | null | undefined
  let commandRunning = false
  let commandEndedAt: number | undefined
  let activePoll: Promise<void> | null = null
  const timer = createPollTimer(() => void runPoll('full'))
  const commands = createCommandWatch(parentTranscriptPath, () => {
    active = true
    schedule()
  })

  const childEmitter = createAntigravityChildTranscriptEmitter({
    brainDir,
    providerSessionId,
    roster,
    emit,
    isDisposed: () => disposed,
    isPaused: () => paused,
    isParentTurnOpen: input.isParentTurnOpen
  })

  const killWatch = createSubagentKillWatch(brainDir, providerSessionId, roster, () => {
    void runPoll('kill-watch')
  })

  const directiveCtx: DirectiveApplyContext = {
    brainDir,
    providerSessionId,
    roster,
    pendingInvokeLabels: [],
    killWatch,
    readParentStopAllWatermark: () =>
      readParentTranscriptWatermark(parentTranscriptPath, parentTail),
    isDisposed: () => disposed,
    isPaused: () => paused,
    emitStatus: childEmitter.emitStatus,
    now,
    onBackgroundCommandsStopped: input.onBackgroundCommandsStopped,
    pollChildTranscript: childEmitter.pollChildTranscript
  }

  const inbox = createParentInbox(directiveCtx, input.isParentTurnOpen)

  const syncTurn = (): string | null | undefined => {
    const turnId = input.parentTurnId?.()
    if (turnId !== undefined && lastTurnId !== undefined && lastTurnId !== turnId) {
      for (const child of roster.values()) {
        child.dependents.openIds.clear()
      }
    }
    if (turnId !== undefined) {
      lastTurnId = turnId
    }
    return turnId
  }

  const hasHelperCommand = (): boolean => {
    const turnId = syncTurn()
    if (
      disposed ||
      (turnId !== undefined ? turnId === null : input.isParentTurnOpen?.() !== true)
    ) {
      return false
    }
    for (const child of roster.values()) {
      if (child.state !== 'working') {
        continue
      }
      const prefix = `${child.id}/task-`
      for (const id of child.dependents.openIds) {
        if (id.startsWith(prefix)) {
          return true
        }
      }
    }
    return false
  }

  const syncHelperCommand = (): { running: boolean; endedAt?: number } => {
    const running = hasHelperCommand()
    if (running) {
      commandEndedAt = undefined
    } else if (commandRunning) {
      commandEndedAt = now()
    }
    commandRunning = running
    return { running, endedAt: commandEndedAt }
  }

  const schedule = (): void => {
    if (disposed || !active || !started || paused) {
      timer.clear()
      killWatch.syncWatching(false)
      return
    }
    killWatch.syncWatching(true)
    const currentNow = now()
    const hasPendingReads =
      commands.dirty() ||
      roster.hasActiveWork() ||
      killWatch.hasPending() ||
      (swarmState.hasBlockedMembers && roster.hasAdmissionCapacity()) ||
      parentTail.offset < parentTail.size ||
      parentDirectiveQueue.index < parentDirectiveQueue.items.length
    const delay =
      hasPendingReads || currentNow < pendingUntil
        ? (options.activePollMs ?? ACTIVE_POLL_MS)
        : roster.hasChildInState('swarm', 'idle') || commands.needsRetry(parentDirectiveQueue)
          ? (options.idleSwarmPollMs ?? IDLE_SWARM_POLL_MS)
          : null
    if (delay === null) {
      inbox.close()
      timer.clear()
      active = false
      return
    }
    timer.arm(currentNow, delay)
  }

  const runPoll = async (mode: 'full' | 'kill-watch'): Promise<void> => {
    if (disposed || !started || paused) {
      return
    }
    if (activePoll) {
      if (mode === 'kill-watch') {
        killWatchRequested = true
      } else {
        resumeRequested = true
      }
      return
    }
    if (mode === 'full') {
      resumeRequested = false
    } else {
      killWatchRequested = false
    }
    activePoll = (async () => {
      try {
        await seedPromise
        if (disposed || paused) {
          return
        }
        if (mode === 'full') {
          syncTurn()
          commands.beforeRead()
        }
        await (mode === 'kill-watch'
          ? stopKilledSwarmChildren(directiveCtx, false)
          : runAntigravityChildPollTick(
              directiveCtx,
              membersPath,
              swarmState,
              parentTranscriptPath,
              parentTail,
              parentDirectiveQueue,
              childEmitter.flushAllPending,
              inbox.reconcile
            ))
      } catch {
        // A file can vanish or refuse a read between stat and open; the next tick retries.
        commands.invalidate()
      } finally {
        syncHelperCommand()
        activePoll = null
        if (!disposed && !paused && started && resumeRequested && active) {
          resumeRequested = false
          queueMicrotask(() => void runPoll('full'))
        } else {
          // Keep the full-poll timer armed while servicing kill-watch events so full polling never starves.
          schedule()
          if (!disposed && !paused && started && killWatchRequested) {
            killWatchRequested = false
            queueMicrotask(() => void runPoll('kill-watch'))
          }
        }
      }
    })()
    await activePoll
  }

  const activate = (expectSpawn = true): void => {
    if (disposed) {
      return
    }
    if (!started) {
      pendingActivate = true
      return
    }
    if (expectSpawn) {
      pendingUntil = Math.max(pendingUntil, now() + PENDING_SPAWN_WINDOW_MS)
    }
    if (!active) {
      active = true
      void runPoll('full')
    } else if (!paused && timer.armed()) {
      schedule()
    }
  }

  const pause = (): void => {
    if (disposed || paused) {
      return
    }
    paused = true
    commands.invalidate()
    resumeRequested = false
    killWatchRequested = false
    timer.clear()
    inbox.close()
    killWatch.close()
  }

  const resume = (): void => {
    if (disposed || !paused) {
      return
    }
    paused = false
    if (!started) {
      return
    }
    killWatch.markSweepAll(true)
    if (pendingActivate) {
      pendingActivate = false
      activate()
      return
    }
    if (active || commands.live()) {
      active = true
      timer.clear()
      void runPoll('full')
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
    observeBackgroundCommands: (live) => {
      if (!disposed && commands.setLive(live)) {
        if (live && started) {
          activate(false)
        } else if (!activePoll) {
          schedule()
        }
      }
    },
    observeUpdate: (update) => {
      if (isChildTriggerUpdate(update)) {
        activate()
      }
    },
    helperBackgroundCommand: () => syncHelperCommand(),
    start: () => {
      if (disposed || started) {
        return
      }
      started = true
      if (pendingActivate || commands.live()) {
        activate(pendingActivate)
        pendingActivate = false
      }
    },
    pause,
    resume,
    dispose: () => {
      disposed = true
      commandRunning = false
      commandEndedAt = undefined
      paused = active = resumeRequested = killWatchRequested = false
      timer.clear()
      inbox.close()
      commands.setLive(false)
      killWatch.dispose()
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
      killWatch.markSweepAll()
      await runPoll('full')
      timer.clear()
    }
  }
}

export const observeAntigravityChildSessions: AcpChildSessionObserverFactory = (input) =>
  createAntigravityChildSessionObserver(input)
