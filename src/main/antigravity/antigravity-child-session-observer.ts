// Observe Antigravity's local Swarm metadata and subagent transcripts and emit child-session
// updates into Orca's shared ACP child-session pipeline.

import { stat } from 'node:fs/promises'
import type { NativeChatSubagentState } from '../../shared/native-chat/native-chat-types'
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
  resolveAntigravityBrainDir,
  seedFileTailAtEnd,
  type FileTail
} from './antigravity-brain-paths'
import {
  drainChildTranscript,
  isChildTriggerUpdate,
  parseParentTranscriptEntry,
  parseTranscriptLines
} from './antigravity-child-transcript-codec'
import { readSwarmMembersFile } from './antigravity-swarm-members'

export { isSafeAntigravityConversationId, resolveAntigravityBrainDir }

const ACTIVE_POLL_MS = 1_000
const IDLE_SWARM_POLL_MS = 3_000
const PENDING_SPAWN_WINDOW_MS = 20_000
const MAX_TRACKED_CHILDREN = 64

type TrackedChild = {
  id: string
  kind: 'swarm' | 'subagent'
  label: string
  state: NativeChatSubagentState
  tokens: number
  reportedState?: NativeChatSubagentState
  reportedLabel?: string
  reportedTokens?: number
  startedReported: boolean
  tail: FileTail
  stepCursor: number
}

export type AntigravityChildObserverOptions = {
  brainDir?: string
  activePollMs?: number
  idleSwarmPollMs?: number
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
  const children = new Map<string, TrackedChild>()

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

  const emitStatus = (child: TrackedChild, forceStarted = false): void => {
    if (
      child.reportedState === child.state &&
      child.reportedLabel === child.label &&
      (child.tokens === 0 || child.reportedTokens === child.tokens) &&
      !forceStarted
    ) {
      return
    }
    const started = forceStarted || (!child.startedReported && child.state === 'working')
    child.startedReported ||= started
    child.reportedState = child.state
    child.reportedLabel = child.label
    child.reportedTokens = child.tokens
    emit(ANTIGRAVITY_CHILD_UPDATE_METHOD, {
      type: 'status',
      rootSessionId: providerSessionId,
      childSessionId: child.id,
      label: child.label,
      state: child.state,
      ...(started ? { started: true } : {}),
      ...(child.tokens > 0 ? { tokens: child.tokens } : {})
    })
  }

  const ensureChild = (
    id: string,
    kind: 'swarm' | 'subagent',
    label: string,
    state: NativeChatSubagentState
  ): TrackedChild | null => {
    if (!isSafeAntigravityConversationId(id) || id === providerSessionId) {
      return null
    }
    const existing = children.get(id)
    if (existing) {
      existing.label = label
      return existing
    }
    if (children.size >= MAX_TRACKED_CHILDREN) {
      return null
    }
    const created: TrackedChild = {
      id,
      kind,
      label,
      state,
      tokens: 0,
      startedReported: false,
      tail: emptyFileTail(),
      stepCursor: 0
    }
    children.set(id, created)
    return created
  }

  const stopWorkingSubagents = (onlyIds?: ReadonlySet<string>): void => {
    for (const child of children.values()) {
      if (
        child.kind === 'subagent' &&
        child.state === 'working' &&
        (!onlyIds || onlyIds.has(child.id))
      ) {
        child.state = 'stopped'
        emitStatus(child)
      }
    }
  }

  const pollChildTranscript = async (child: TrackedChild): Promise<void> => {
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
  }

  const pollSwarmMembers = async (): Promise<void> => {
    const next = await readSwarmMembersFile(membersPath, membersStat)
    if (!next) {
      return
    }
    membersStat = next.stat
    for (const member of next.members) {
      if (member.state === 'stopped' && !children.has(member.id)) {
        continue
      }
      const child = ensureChild(member.id, 'swarm', member.label, member.state)
      if (child) {
        child.state = member.state
        emitStatus(child)
      }
    }
  }

  const pollParentTranscript = async (): Promise<void> => {
    const entries = parseTranscriptLines(await readAppendedLines(parentTranscriptPath, parentTail))
    for (const entry of entries) {
      for (const directive of parseParentTranscriptEntry(entry)) {
        if (directive.kind === 'pending-label') {
          pendingInvokeLabels.push(directive.label)
        } else if (directive.kind === 'spawned') {
          const child = ensureChild(
            directive.id,
            'subagent',
            pendingInvokeLabels.shift() ?? 'Subagent',
            'working'
          )
          if (child) {
            child.state = 'working'
            emitStatus(child, true)
          }
        } else if (directive.kind === 'idle') {
          const child = children.get(directive.id)
          if (child?.kind === 'subagent') {
            await pollChildTranscript(child)
            child.state = 'completed'
            emitStatus(child)
          }
        } else {
          stopWorkingSubagents(directive.kind === 'stop-ids' ? directive.ids : undefined)
        }
      }
    }
  }

  const schedule = (): void => {
    if (disposed || !active) {
      return
    }
    clearTimer()
    const list = [...children.values()]
    const hasWorking = list.some((child) => child.state === 'working')
    const hasIdleSwarm = list.some((child) => child.kind === 'swarm' && child.state === 'idle')
    const delay =
      hasWorking || now() < pendingUntil
        ? (options.activePollMs ?? ACTIVE_POLL_MS)
        : hasIdleSwarm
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
      for (const child of children.values()) {
        if (disposed) {
          return
        }
        await pollChildTranscript(child)
      }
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
      children.clear()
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
