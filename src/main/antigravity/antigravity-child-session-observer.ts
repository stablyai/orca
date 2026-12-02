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
  readAntigravitySubagentLabel,
  readAppendedLines,
  resolveAntigravityBrainDir,
  seedFileTailAtEnd
} from './antigravity-brain-paths'
import {
  AntigravityChildRoster,
  isTerminalChildState,
  type TrackedAntigravityChild
} from './antigravity-child-roster'
import {
  drainChildTranscript,
  isChildTriggerUpdate,
  parseParentTranscriptEntry,
  parseTranscriptLines,
  type ParentTranscriptDirective
} from './antigravity-child-transcript-codec'
import { readSwarmMembersFile } from './antigravity-swarm-members'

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
): (AcpChildSessionObserver & { flushForTest?: () => Promise<void> }) | null {
  const { providerSessionId, emit, now } = input
  if (!isSafeAntigravityConversationId(providerSessionId)) {
    return null
  }
  const brainDir = options.brainDir ?? resolveAntigravityBrainDir(input.launch)
  const parentTranscriptPath = antigravityTranscriptPath(brainDir, providerSessionId)
  const membersPath = antigravitySwarmMembersPath(brainDir, providerSessionId)
  const parentTail = emptyFileTail()
  let membersStat = { mtimeMs: 0, size: 0 }
  const pendingInvokeLabels: string[] = []
  const roster = new AntigravityChildRoster(providerSessionId, options.maxTrackedChildren)

  let disposed = false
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

  const startWorking = (child: TrackedAntigravityChild): void => {
    child.repliedToParent = false
    child.turnEnded = false
    child.state = 'working'
    emitStatus(child, true)
  }

  const pollChildTranscript = async (child: TrackedAntigravityChild): Promise<void> => {
    const drained = await drainChildTranscript(
      antigravityTranscriptPath(brainDir, child.id),
      child.id,
      child.tail,
      child.stepCursor
    )
    if (disposed) {
      return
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
  }

  const pollSwarmMembers = async (): Promise<void> => {
    const next = await readSwarmMembersFile(membersPath, membersStat)
    if (disposed || !next) {
      return
    }
    membersStat = next.stat
    for (const member of next.members) {
      if (member.state === 'stopped' && !roster.has(member.id)) {
        continue
      }
      const prevState = roster.get(member.id)?.state
      const child = roster.ensure(member.id, 'swarm', member.label, member.state)
      if (!child) {
        continue
      }
      child.state = member.state
      const restarted =
        prevState !== undefined && isTerminalChildState(prevState) && member.state === 'working'
      emitStatus(child, restarted)
    }
  }

  const applyParentDirective = async (directive: ParentTranscriptDirective): Promise<void> => {
    if (directive.kind === 'pending-label') {
      pendingInvokeLabels.push(directive.label)
      return
    }
    if (directive.kind === 'spawned') {
      const metaLabel = await readAntigravitySubagentLabel(
        brainDir,
        providerSessionId,
        directive.id
      )
      if (disposed) {
        return
      }
      const label = metaLabel ?? pendingInvokeLabels.shift() ?? 'Subagent'
      const child = roster.ensure(directive.id, 'subagent', label, 'working')
      if (child) {
        startWorking(child)
      }
      return
    }
    if (directive.kind === 'idle') {
      const child = roster.get(directive.id)
      if (child?.kind === 'subagent') {
        await pollChildTranscript(child)
        if (!disposed) {
          child.state = 'completed'
          emitStatus(child)
        }
      }
      return
    }
    if (directive.kind === 'child-message') {
      const child = roster.get(directive.id)
      if (child?.kind === 'subagent' && child.state === 'working') {
        child.repliedToParent = true
        await pollChildTranscript(child)
      }
      return
    }
    if (directive.kind === 'wake') {
      const child = roster.reopenSubagent(directive.id)
      if (child && child.state !== 'working') {
        startWorking(child)
      }
      return
    }
    for (const stopped of roster.stopWorkingSubagents(
      directive.kind === 'stop-ids' ? directive.ids : undefined
    )) {
      emitStatus(stopped)
    }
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
        await applyParentDirective(directive)
      }
    }
  }

  const schedule = (): void => {
    if (disposed || !active) {
      return
    }
    clearTimer()
    const delay =
      roster.hasActiveWork() || now() < pendingUntil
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
    if (disposed || polling) {
      return
    }
    polling = true
    try {
      await seedParentPromise
      if (disposed) {
        return
      }
      await pollSwarmMembers()
      await pollParentTranscript()
      for (const child of roster.values()) {
        if (disposed) {
          return
        }
        if (!isTerminalChildState(child.state)) {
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
    pendingUntil = Math.max(pendingUntil, now() + PENDING_SPAWN_WINDOW_MS)
    if (!active) {
      active = true
      void tick()
    } else if (timer !== null) {
      schedule()
    }
  }

  const seedParentPromise = seedFileTailAtEnd(parentTranscriptPath, parentTail)
  void seedParentPromise
    .then(() => stat(membersPath))
    .then((st) => {
      if (!disposed && st.isFile()) {
        activate()
      }
    })
    .catch(() => undefined)

  return {
    observeUpdate: (update) => {
      if (isChildTriggerUpdate(update)) {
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
    flushForTest: async () => {
      active = true
      await tick()
      clearTimer()
    }
  }
}

export const observeAntigravityChildSessions: AcpChildSessionObserverFactory = (input) =>
  createAntigravityChildSessionObserver(input)
