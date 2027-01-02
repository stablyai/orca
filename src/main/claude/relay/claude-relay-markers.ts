import {
  registerReattachableProviderRelayAgent,
  type ProviderRelayWorkMarkers
} from '../../provider-relay/app-provider-relays'
import type { ProviderRelayAttachResult } from '../../daemon/protocol/daemon-provider-relay-protocol'
import { claudeRelayAckFloor } from './claude-relay-ack-floor'
import {
  CLAUDE_RELAY_ITEM_CONTINUATION,
  CLAUDE_TERMINAL_TASK_STATUSES
} from './claude-relay-continuation'

/** Recorded with each Claude relay; this build reattaches it. */
const CLAUDE_RELAY_AGENT = 'claude-code'
registerReattachableProviderRelayAgent(CLAUDE_RELAY_AGENT, { provider: 'claude' })

const SESSION = [['session_id']]
const TASK = [['task_id']]
const subtype = (is: string) => ({ path: ['subtype'], is })
const state = (is: string) => ({ path: ['state'], is })

/** Count turns by session_id and background tasks by task_id, even after their turn ends. */
export const CLAUDE_RELAY_WORK_MARKERS: ProviderRelayWorkMarkers = {
  agent: CLAUDE_RELAY_AGENT,
  ackFloor: claudeRelayAckFloor,
  continuation: CLAUDE_RELAY_ITEM_CONTINUATION,
  // The CLI's keep-alive while a request is open, every 30 s; the SDK only reads a startup mark off it.
  quiet: ['keep_alive'],
  markers: [
    {
      group: 'turn',
      name: 'system',
      effect: 'start',
      when: [subtype('session_state_changed'), state('running')],
      key: [SESSION]
    },
    {
      group: 'turn',
      name: 'system',
      effect: 'end',
      when: [subtype('session_state_changed'), state('idle')],
      key: [SESSION]
    },
    // Queued turns can skip the running state, and older CLIs emit only the per-turn init.
    {
      group: 'turn',
      name: 'command_lifecycle',
      effect: 'start',
      when: [state('started')],
      key: [SESSION]
    },
    { group: 'turn', name: 'system', effect: 'start', when: [subtype('init')], key: [SESSION] },
    { group: 'turn', name: 'result', effect: 'end', key: [SESSION] },
    {
      group: 'task',
      name: 'system',
      effect: 'start',
      when: [subtype('task_started')],
      key: [TASK]
    },
    {
      group: 'task',
      name: 'system',
      effect: 'end',
      when: [subtype('task_notification')],
      key: [TASK]
    },
    ...CLAUDE_TERMINAL_TASK_STATUSES.map((status) => ({
      group: 'task',
      name: 'system',
      effect: 'end' as const,
      when: [subtype('task_updated'), { path: ['patch', 'status'], is: status }],
      key: [TASK]
    })),
    {
      group: 'task',
      name: 'system',
      effect: 'roster',
      when: [subtype('background_tasks_changed')],
      list: ['tasks'],
      key: [TASK]
    }
  ]
}

/** Background tasks open when the last app let go, and those that ended since, from an attach. */
export function claudeRelayAttachTaskIds(
  attach: Pick<ProviderRelayAttachResult, 'openWork' | 'endedWork'> | null
): { taskIds: string[]; endedTaskIds: string[] } {
  const open = (attach?.openWork?.task ?? []).flatMap(([id]) => id ?? [])
  // A list can name a task again after leaving it out, and the daemon keeps both.
  const ended = (attach?.endedWork?.task ?? []).flatMap(([id]) => id ?? [])
  const endedTaskIds = ended.filter((id) => !open.includes(id))
  return { taskIds: [...new Set([...open, ...endedTaskIds])], endedTaskIds }
}

/** Whether Claude was in a turn cycle when the last app let go, from an attach. One that ended since
 *  still counts: its lines, end included, are in the replay. False when that app never said (a crash). */
export function claudeRelayAttachInCycle(
  attach: Pick<ProviderRelayAttachResult, 'openWork' | 'endedWork'> | null
): boolean {
  return [attach?.openWork?.turn, attach?.endedWork?.turn].some((turns) => !!turns?.length)
}

/** The chat's open work for a detached idle stop, keyed as `CLAUDE_RELAY_WORK_MARKERS` key it. */
export function claudeRelayOpenWork(
  session: {
    providerSessionId: string
    childWork: { live: ReadonlyMap<string, unknown> }
    betweenCycles?: boolean
  },
  rootTurnRunning: boolean
): Record<string, string[][]> {
  // A cycle starts before the turn its message opens, so Claude can be in one with no turn here yet.
  const inCycle = rootTurnRunning || session.betweenCycles === false
  return {
    turn: inCycle ? [[session.providerSessionId]] : [],
    task: [...session.childWork.live.keys()].map((taskId) => [taskId])
  }
}
