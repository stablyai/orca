import {
  isAgentCliUpdateAgent,
  type AgentCliUpdateAgent
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update'
import {
  AGENT_CLI_UPDATE_RUN_TIMEOUT_MS,
  type AgentCliUpdateRun
} from '../../../../../src/shared/agent-launch/installation/agent-cli-update-runs'
import {
  subscribeSharedClientEvents,
  type SharedClientEvent
} from '../../../transport/connection/shared-client-events'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

// Window to pair a phone-started run's RPC reply with its matching `agentCliUpdateFinished` event.
const OWN_RUN_FINISH_COALESCE_MS = 5_000

export type CheckAttempt = {
  phase: 'queued' | 'reading' | 'succeeded' | 'failed'
  retryOnFailure?: boolean
  retry?: CheckAttempt
}

// Only a second signal sharing an unfinished check earns a retry. The retry starts unpaired.
function shareCheck(check: CheckAttempt, forceCheck: () => CheckAttempt): void {
  if (check.retryOnFailure) {
    return
  }
  if (check.phase === 'failed') {
    forceCheck()
  } else if (check.phase !== 'succeeded') {
    check.retryOnFailure = true
  }
}

export type UnansweredRun = {
  row: AgentCliUpdateRun
  deadline: ReturnType<typeof setTimeout>
  /** Set once the host emitted `agentCliUpdateFinished` for this agent. */
  finished: boolean
}

export type ActiveOwnRun = {
  finishSeen: boolean
  waitingForAnswer: boolean
  /** A timed-out update still needs its finish read while waiting for a late answer. */
  finishEventCheck: CheckAttempt | null
}

type PendingOwnFinish = {
  expiresAt: number
  check: CheckAttempt
  /** Set if a retry started before this previous run's finish event arrived. */
  superseded: boolean
}

export type HostUpdateEventState = {
  unanswered: Map<AgentCliUpdateAgent, UnansweredRun>
  activeOwnRuns: Map<AgentCliUpdateAgent, ActiveOwnRun>
  pendingOwnFinish: Map<AgentCliUpdateAgent, PendingOwnFinish>
  eventListeners: number
  lastFinishedEvent: Extract<SharedClientEvent, { type: 'agentCliUpdateFinished' }> | null
}

export function createHostUpdateEventState(): HostUpdateEventState {
  return {
    unanswered: new Map(),
    activeOwnRuns: new Map(),
    pendingOwnFinish: new Map(),
    eventListeners: 0,
    lastFinishedEvent: null
  }
}

const followed = new WeakMap<HostUpdateEventState, { client: RpcClient; stop: () => void }>()

/** Stops watching a computer once none of its runs is unanswered, or when it is forgotten. */
export function stopFollowingLostRuns(state: HostUpdateEventState): void {
  const active = followed.get(state)
  if (!active) {
    return
  }
  followed.delete(state)
  active.stop()
}

export function forgetUnansweredRun(state: HostUpdateEventState, agent: AgentCliUpdateAgent): void {
  const lost = state.unanswered.get(agent)
  if (!lost) {
    return
  }
  clearTimeout(lost.deadline)
  state.unanswered.delete(agent)
  state.activeOwnRuns.delete(agent)
  if (state.unanswered.size === 0) {
    stopFollowingLostRuns(state)
  }
}

export function startActiveOwnRun(
  state: HostUpdateEventState,
  agent: AgentCliUpdateAgent
): ActiveOwnRun {
  const pending = state.pendingOwnFinish.get(agent)
  if (pending) {
    if (Date.now() > pending.expiresAt) {
      state.pendingOwnFinish.delete(agent)
    } else {
      pending.superseded = true
    }
  }
  const activeRun: ActiveOwnRun = {
    finishSeen: false,
    waitingForAnswer: true,
    finishEventCheck: null
  }
  state.activeOwnRuns.set(agent, activeRun)
  return activeRun
}

export function dropActiveOwnRun(
  state: HostUpdateEventState,
  agent: AgentCliUpdateAgent,
  activeRun: ActiveOwnRun
): void {
  if (state.activeOwnRuns.get(agent) === activeRun) {
    state.activeOwnRuns.delete(agent)
  }
}

/** Moves an active lost-run follower onto a newer client without opening a brand-new stream. */
export function reattachLostRuns(
  state: HostUpdateEventState,
  client: RpcClient,
  forceCheck: () => CheckAttempt,
  isCurrent: () => boolean
): void {
  const active = followed.get(state)
  if (!active || active.client === client) {
    return
  }
  followLostRuns(state, client, forceCheck, isCurrent)
}

export function checkUnansweredRun(
  state: HostUpdateEventState,
  agent: AgentCliUpdateAgent,
  row: AgentCliUpdateRun,
  active: ActiveOwnRun,
  recheck: () => CheckAttempt,
  expire: () => void
): CheckAttempt {
  active.waitingForAnswer = false
  const deadline = setTimeout(() => {
    forgetUnansweredRun(state, agent)
    expire()
  }, AGENT_CLI_UPDATE_RUN_TIMEOUT_MS)
  state.unanswered.set(agent, { row, deadline, finished: active.finishSeen })
  const initial = recheck()
  if (active.finishSeen) {
    active.finishEventCheck = initial
    initial.retryOnFailure = true
  }
  return initial
}

/** Follows a computer's event stream for its unanswered runs until none remains. */
export function followLostRuns(
  state: HostUpdateEventState,
  client: RpcClient,
  forceCheck: () => CheckAttempt,
  isCurrent: () => boolean,
  initialCheck: CheckAttempt | null = null
): void {
  if (!isCurrent() || state.unanswered.size === 0) {
    stopFollowingLostRuns(state)
    return
  }
  if (followed.get(state)?.client === client) {
    return
  }
  stopFollowingLostRuns(state)
  let pendingInitialCheck = initialCheck
  const stop = subscribeSharedClientEvents(client, (event) => {
    if (!isCurrent() || state.unanswered.size === 0) {
      stopFollowingLostRuns(state)
      return
    }
    if (event.type === 'agentCliUpdateFinished') {
      if (isAgentCliUpdateAgent(event.agent) && state.unanswered.has(event.agent)) {
        handleAgentCliUpdateFinished(state, event, forceCheck, isCurrent)
      }
      return
    }
    // A stream that just opened may have missed the finish; skip the initial ready of a brand-new
    // wire if markUnanswered already sent a healthy check on this live connection.
    if (event.type === 'ready' && !('joined' in event)) {
      const initial = pendingInitialCheck
      pendingInitialCheck = null
      if (initial && !('replayed' in event) && initial.phase !== 'failed') {
        return
      }
      forceCheck()
    }
  })
  followed.set(state, { client, stop })
}

/** Follows agent CLI update finishes on a computer while a screen showing them is mounted. */
export function subscribeUpdateFinishEvents(
  state: HostUpdateEventState,
  client: RpcClient,
  forceCheck: () => CheckAttempt,
  isCurrent: () => boolean
): () => void {
  state.eventListeners += 1
  if (state.unanswered.size > 0) {
    followLostRuns(state, client, forceCheck, isCurrent)
  }
  const stop = subscribeSharedClientEvents(client, (event) => {
    if (event.type === 'agentCliUpdateFinished') {
      handleAgentCliUpdateFinished(state, event, forceCheck, isCurrent)
      return
    }
    // A fresh wire cannot deliver an own-run finish event emitted before the stream opened.
    if (event.type === 'ready' && !('joined' in event)) {
      state.pendingOwnFinish.clear()
    }
  })
  let stopped = false
  return () => {
    if (stopped) {
      return
    }
    stopped = true
    stop()
    state.eventListeners = Math.max(0, state.eventListeners - 1)
    if (state.eventListeners === 0) {
      state.pendingOwnFinish.clear()
    }
  }
}

function handleAgentCliUpdateFinished(
  state: HostUpdateEventState,
  event: Extract<SharedClientEvent, { type: 'agentCliUpdateFinished' }>,
  forceCheck: () => CheckAttempt,
  isCurrent: () => boolean
): void {
  if (!isCurrent() || state.lastFinishedEvent === event) {
    return
  }
  state.lastFinishedEvent = event
  const agent = isAgentCliUpdateAgent(event.agent) ? event.agent : null
  if (agent) {
    const unanswered = state.unanswered.get(agent)
    if (unanswered) {
      unanswered.finished = true
    }
    const pending = state.pendingOwnFinish.get(agent)
    if (pending) {
      state.pendingOwnFinish.delete(agent)
      if (Date.now() <= pending.expiresAt) {
        shareCheck(pending.check, forceCheck)
        return
      }
      if (pending.superseded) {
        // Delayed event from a superseded prior run must not bind a newer active run's check.
        forceCheck()
        return
      }
    }
  }
  const active = agent && state.activeOwnRuns.get(agent)
  if (active) {
    active.finishSeen = true
    // An older same-agent finish can arrive mid-install. Read after the answer or on loss.
    if (active.waitingForAnswer) {
      return
    }
    active.finishEventCheck = forceCheck()
    return
  }
  forceCheck()
}

/** Triggers one post-answer check unless the host's finish event already started a healthy one. */
export function recheckAfterOwnRunAnswer(
  state: HostUpdateEventState,
  agent: AgentCliUpdateAgent,
  activeRun: ActiveOwnRun,
  forceCheck: () => CheckAttempt
): void {
  if (activeRun.finishEventCheck) {
    shareCheck(activeRun.finishEventCheck, forceCheck)
    return
  }
  const attempt = forceCheck()
  if (activeRun.finishSeen) {
    attempt.retryOnFailure = true
  } else if (state.eventListeners > 0) {
    state.pendingOwnFinish.set(agent, {
      expiresAt: Date.now() + OWN_RUN_FINISH_COALESCE_MS,
      check: attempt,
      superseded: false
    })
  }
}

export function clearHostUpdateEventState(state: HostUpdateEventState): void {
  for (const run of state.unanswered.values()) {
    clearTimeout(run.deadline)
  }
  state.unanswered.clear()
  state.activeOwnRuns.clear()
  state.pendingOwnFinish.clear()
  stopFollowingLostRuns(state)
}
