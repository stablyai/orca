import { describe, expect, it, vi } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ProviderRelayCarriedWork } from '../../provider-relay/provider-relay-carried-work'
import { policyFor } from '../../provider-relay/provider-relay-detach-policy-for'
import { policyForDaemon } from '../../provider-relay/provider-relay-daemon-policy'
import {
  ProviderRelayDetachedCap,
  RELAY_DETACHED_CAP_MS,
  type CappableRelay
} from '../../daemon/provider-relay/provider-relay-detached-cap'
import { ProviderRelayIdleStop } from '../../daemon/provider-relay/provider-relay-idle-stop'
import {
  ProviderRelayOpenWork,
  ProviderRelayWorkReader
} from '../../daemon/provider-relay/provider-relay-work-markers'
import {
  opencodeToolBackgroundTasks,
  opencodeToolReceiptRunning
} from '../acp-dialects/opencode-background-shells'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { acpLaunchSpecFor } from '../launch/acp-launch-registry'
import { acpRelayOpenWork, acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import type { AcpLocalPidProbe, AcpLocalPidProbeResult } from './acp-background-task-timeline'

const SESSION = 'oc-session-1'
const OPENCODE_DIALECT = acpLaunchSpecFor('opencode2')!.dialect

const chunk = (messageId: string, text: string) => ({
  sessionUpdate: 'agent_message_chunk',
  messageId,
  content: { type: 'text', text }
})

const shellUpdate = (
  toolCallId: string,
  metadata: Record<string, unknown>,
  status: 'completed' | 'failed' = 'completed'
) => ({
  sessionUpdate: 'tool_call_update' as const,
  toolCallId,
  status,
  rawOutput: { metadata }
})

function createHarness(dialect = OPENCODE_DIALECT, probeLocalPid?: AcpLocalPidProbe) {
  const translator = new AcpTimelineTranslator({
    sessionId: SESSION,
    dialect,
    ...(probeLocalPid ? { probeLocalPid } : {})
  })
  const childWork = new AcpLiveChildWork(
    () => ({ subagents: false, backgroundTasks: false }),
    (taskId) => translator.backgroundTasks.hidesFromChildWork(taskId)
  )
  const evidence: AgentChildWorkEvidence[] = []
  const apply = (events: ProviderTimelineEvent[], at: number) => {
    evidence.push(...childWork.subagents(translator.backgroundTasks.drainRemovals()))
    events.forEach((event) => evidence.push(...childWork.tasks(event, at)))
    return events
  }
  const update = (body: Record<string, unknown>, at: number) =>
    apply(translator.notification('session/update', { sessionId: SESSION, update: body }, at), at)
  const blocks = (events: ProviderTimelineEvent[]) =>
    events.flatMap((e) =>
      e.type === 'item.update' && e.body.kind === 'message'
        ? e.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )
  const taskBlocks = (body: Record<string, unknown>, at: number) => blocks(update(body, at))
  return { translator, childWork, evidence, apply, update, blocks, taskBlocks }
}

const rpcUpdate = (update: Record<string, unknown>) =>
  JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: SESSION, update }
  })

const startCall = (
  h: ReturnType<typeof createHarness>,
  toolCallId: string,
  rawInput: Record<string, unknown>,
  at: number
) =>
  h.update(
    {
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'shell',
      kind: 'execute',
      status: 'in_progress',
      rawInput
    },
    at
  )

const launchShell = (
  h: ReturnType<typeof createHarness>,
  at: number,
  callId = 'call_bg',
  shellId = 'sh_1',
  command = 'gh run watch'
) => {
  startCall(h, callId, { command, background: true }, at)
  return h.update(shellUpdate(callId, { status: 'running', shellID: shellId, pid: 123 }), at + 1)
}

describe('OpenCode background shell tasks', () => {
  it('parses terminal shell precedence with resilient optional fields and isolates Kilo/Mimo', () => {
    const tool = {
      kind: 'tool-call' as const,
      name: 'shell',
      input: {},
      state: 'completed' as const
    }
    const running = shellUpdate('call_1', { status: 'RUNNING', shellID: 'sh_1', exit: '0' })
    expect(opencodeToolReceiptRunning(running)).toEqual({ taskId: 'sh_1' })
    expect(
      opencodeToolReceiptRunning(
        shellUpdate('call_1', { status: 'running', shellID: 'sh_1', pid: 42 })
      )
    ).toEqual({ taskId: 'sh_1', pid: 42 })
    expect(opencodeToolBackgroundTasks(running, tool, 10)).toEqual([
      expect.objectContaining({ taskId: 'sh_1', state: 'working', wakePinned: true, startedAt: 10 })
    ])

    // Precedence: killed -> idle > failed/non-zero exit -> blocked > completed/exit 0 -> done.
    const cases: [Record<string, unknown>, 'completed' | 'failed', string | null][] = [
      [{ shellID: 'sh_1', killed: true, status: 'failed', exit: 137 }, 'completed', 'idle'],
      [{ shellID: 'sh_1', status: 'completed', exit: 2 }, 'completed', 'blocked'],
      [{ shellID: 'sh_1', exit: 0 }, 'completed', 'done'],
      [{ shellID: 'sh_1', status: 'running' }, 'failed', null]
    ]
    for (const [meta, status, state] of cases) {
      const got = opencodeToolBackgroundTasks(shellUpdate('call_1', meta, status), tool)
      expect(got).toEqual(
        state ? [expect.objectContaining({ taskId: 'sh_1', state, knownOnly: true })] : []
      )
    }

    const wireRunning = shellUpdate('call_1', { status: 'running', shellID: 'sh_1' })
    for (const agent of ['kilo', 'mimo-code'] as const) {
      const other = createHarness(acpLaunchSpecFor(agent)!.dialect)
      other.translator.openPrompt('msg-1', 10)
      expect(other.blocks(launchShell(other, 100))).toEqual([])
      const reader = new ProviderRelayWorkReader(acpRelayWorkMarkers(agent).markers)
      expect(reader.read(rpcUpdate(wireRunning)).filter((c) => c.group === 'wake-task')).toEqual([])
    }
  })

  it('pins running receipts, preserves origin on polls, settles at wake end, and enforces monotonicity', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    h.update(chunk('agent-msg-1', 'Starting job.'), 50)
    expect(h.blocks(launchShell(h, 100))).toMatchObject([
      {
        taskId: 'sh_1',
        state: 'working',
        kind: 'command',
        parentToolUseId: 'call_bg',
        label: 'gh run watch',
        startedAt: 101
      }
    ])
    expect(h.evidence[0]).toMatchObject({
      type: 'live',
      child: { handle: { id: 'acp-task:sh_1' }, state: 'working' }
    })
    expect(
      h.taskBlocks(shellUpdate('call_poll', { status: 'running', shellID: 'sh_1' }), 150)
    ).toMatchObject([
      { taskId: 'sh_1', state: 'working', parentToolUseId: 'call_bg', startedAt: 101 }
    ])
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    h.update(chunk('agent-msg-1', 'late noise'), 300)
    h.update({ sessionUpdate: 'usage_update', used: 100, size: 200_000 }, 400)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])
    h.update(chunk('msg_wake', 'Finished.'), 1_000)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(1_100), 1_100))).toMatchObject([
      { taskId: 'sh_1', state: 'unverifiable', startedAt: 101, settledAt: 1_100 }
    ])
    expect(h.evidence.at(-1)).toMatchObject({ type: 'removed', handle: { id: 'acp-task:sh_1' } })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.childWork.restated(1_150)).toEqual([])
    expect(
      h.taskBlocks(shellUpdate('call_poll_stale', { status: 'running', shellID: 'sh_1' }), 1_200)
    ).toEqual([])
    expect(
      h.blocks(
        h.translator.backgroundTasks.translate(
          [{ taskId: 'sh_1', state: 'unverifiable', summary: 'ok' }],
          { thread: SESSION }
        )
      )
    ).toMatchObject([{ taskId: 'sh_1', state: 'unverifiable', summary: 'ok' }])
  })

  it('promotes a late terminal receipt for an unverifiable shell evicted from the settled cache', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 100, 'call_1', 'sh_1')
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    h.update(chunk('msg_wake', 'Finished.'), 300)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(400), 400))).toMatchObject([
      { taskId: 'sh_1', state: 'unverifiable', settledAt: 400 }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])

    // Evict sh_1's unverifiable block from the 128-entry settled cache.
    h.translator.openPrompt('msg-3', 500)
    for (let i = 0; i < 129; i++) {
      launchShell(h, 600 + i * 10, `call_${i}`, `sh_${i + 2}`)
      h.update(
        shellUpdate(`call_${i}`, { shellID: `sh_${i + 2}`, status: 'completed', exit: 0 }),
        605 + i * 10
      )
    }
    expect(
      h.taskBlocks(
        shellUpdate('call_poll', { shellID: 'sh_1', status: 'completed', exit: 0 }),
        2_000
      )
    ).toMatchObject([
      {
        taskId: 'sh_1',
        state: 'done',
        label: 'gh run watch',
        parentToolUseId: 'call_1',
        settledAt: 2_000
      }
    ])
  })

  it('promotes a late receipt naming the external id of a handed-off unverifiable task evicted from the settled alias cache', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    startCall(h, 'call_bg', { command: 'gh run watch', background: true }, 100)
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    h.taskBlocks(shellUpdate('call_bg', { status: 'running', shellID: 'sh_1' }), 300)
    h.update(chunk('msg_wake', 'Done.'), 400)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(450), 450))).toMatchObject([
      { taskId: 'call_bg', state: 'unverifiable', settledAt: 450 }
    ])

    // Evict call_bg from the 128-entry settled caches (block and sh_1 alias) with handed-off completions.
    for (let i = 0; i < 129; i++) {
      const at = 500 + i * 10
      h.translator.openPrompt(`msg_churn_${i}`, at)
      startCall(h, `call_${i}`, { command: `job ${i}`, background: true }, at + 1)
      h.apply(
        h.translator.promptResult(`msg_churn_${i}`, { stopReason: 'end_turn' }, at + 2),
        at + 2
      )
      h.update(shellUpdate(`call_${i}`, { status: 'running', shellID: `sh_${i + 2}` }), at + 3)
      h.update(
        shellUpdate(`call_${i}`, { shellID: `sh_${i + 2}`, status: 'completed', exit: 0 }),
        at + 4
      )
    }
    expect(
      h.taskBlocks(
        shellUpdate('call_poll', { shellID: 'sh_1', status: 'completed', exit: 0 }),
        2_000
      )
    ).toMatchObject([{ taskId: 'call_bg', state: 'done', label: 'gh run watch', settledAt: 2_000 }])
  })

  it('removes only shells acknowledged as stopped without waiting for a reactive wake', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 20, 'call_a', 'sh_a')
    launchShell(h, 30, 'call_b', 'sh_b')

    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 50), 50)

    h.translator.openPrompt('msg-2', 60)
    const cancel = { sessionUpdate: 'tool_call_update', toolCallId: 'cancel_1' }
    h.update(
      { ...cancel, sessionUpdate: 'tool_call', name: 'cancel', title: 'cancel', status: 'pending' },
      70
    )
    h.update(
      {
        ...cancel,
        status: 'in_progress',
        rawInput: { ids: ['sh_a', 'sh_b', 'sh_a', 'sh_unknown'] }
      },
      80
    )
    const text = 'Cancelled sh_a.\nNo running background work with id sh_b.\nCancelled sh_unknown.'
    const receipt = {
      ...cancel,
      status: 'completed',
      content: [{ type: 'content', content: { type: 'text', text } }]
    }
    const cancelled = h.taskBlocks(receipt, 90)

    h.update(shellUpdate('call_a', { shellID: 'sh_a', status: 'running' }), 110)
    h.update(
      shellUpdate('call_b', { shellID: 'sh_b', status: 'running', interrupted: true }, 'failed'),
      120
    )
    h.apply(h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 130), 130)

    expect(cancelled).toMatchObject([{ taskId: 'sh_a', state: 'idle', parentToolUseId: 'call_a' }])
    expect(h.childWork.restated(140).map((e) => e.child.handle.id)).toEqual(['acp-task:sh_b'])
  })

  it('settles nothing when a cancel ID spans lines', () => {
    const text =
      'No running background work with id bad\nCancelled sh_a.\nNo running background work with id sh_a.'
    const receipt = {
      toolCallId: 'cancel_1',
      status: 'completed' as const,
      content: [{ type: 'content' as const, content: { type: 'text' as const, text } }]
    }
    const tool = {
      kind: 'tool-call' as const,
      name: 'cancel',
      input: { ids: ['bad\nCancelled sh_a', 'sh_a'] },
      state: 'completed' as const
    }
    expect(opencodeToolBackgroundTasks(receipt, tool)).toEqual([])
  })

  it('keeps wake-confirmed and newly launched shells alive across wake end and settles on cancelled wake', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 100, 'call_1', 'sh_1', 'sleep 60')
    launchShell(h, 110, 'call_2', 'sh_2', 'npm run dev')
    launchShell(h, 120, 'call_3', 'sh_3', 'vitest')

    expect(
      h.taskBlocks(shellUpdate('call_wait', { shellID: 'sh_1', status: 'running' }, 'failed'), 130)
    ).toEqual([])
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'cancelled' }, 200, 'steer'), 200)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1', 'sh_2', 'sh_3'])

    h.update(chunk('msg_wake', 'Checking shells.'), 300)
    expect(
      h.taskBlocks(
        shellUpdate('call_check_3', { shellID: 'sh_3', status: 'completed', exit: 0 }),
        310
      )
    ).toMatchObject([{ taskId: 'sh_3', state: 'done', settledAt: 310 }])
    h.update(shellUpdate('call_poll_2', { shellID: 'sh_2', status: 'running' }), 320)
    launchShell(h, 330, 'call_4', 'sh_4', 'tail -f log')

    expect(h.blocks(h.apply(h.translator.endAgentTurn(400), 400))).toMatchObject([
      { taskId: 'sh_1', state: 'unverifiable', settledAt: 400 }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_2', 'sh_4'])

    h.update(chunk('msg_wake_2', 'Stopped.'), 600)
    expect(
      h.blocks(h.apply(h.translator.endAgentTurn(650, 'cancelled', 'stop'), 650))
    ).toMatchObject([
      { taskId: 'sh_2', state: 'unverifiable' },
      { taskId: 'sh_4', state: 'unverifiable' }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('promotes late handed-off receipts, guards against poll clobbering, and avoids stale idle holds', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    startCall(h, 'call_bg', { command: 'gh run watch', background: true }, 100)
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    expect(h.childWork.restated(210)).toEqual([])
    expect(
      h.taskBlocks(shellUpdate('call_bg', { status: 'running', shellID: 'sh_1' }), 300)
    ).toMatchObject([{ taskId: 'call_bg', state: 'working', label: 'gh run watch' }])
    expect(h.childWork.restated(310)).toHaveLength(1)
    h.translator.openPrompt('msg-2', 320)
    startCall(h, 'call_poll', { shellID: 'sh_1' }, 330)
    h.apply(h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 340), 340)
    expect(
      h.taskBlocks(shellUpdate('call_poll', { status: 'running', shellID: 'sh_1' }), 350)
    ).toMatchObject([
      { taskId: 'call_poll', state: 'done', settledAt: 350 },
      { taskId: 'call_bg', state: 'working', label: 'gh run watch' }
    ])
    h.update(chunk('msg_wake', 'Done.'), 400)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(450), 450))).toMatchObject([
      { taskId: 'call_bg', state: 'unverifiable', settledAt: 450 }
    ])
    expect(h.childWork.restated(460)).toEqual([])
    h.update(shellUpdate('call_bg', { status: 'running', shellID: 'sh_1' }), 500)
    expect(h.translator.ownership.tools.backgrounded.hasUnverified(501)).toBe(false)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('restates wake-pinned shells cleanly across restart without leaking relay carried work', () => {
    const h = createHarness()
    expect(
      h.translator.backgroundTasks.restate(
        {
          type: 'background-task',
          taskId: 'call_bg',
          parentToolUseId: 'call_bg',
          kind: 'command',
          label: 'gh run watch',
          state: 'working',
          startedAt: 100
        },
        SESSION,
        true
      )
    ).not.toBeNull()
    expect(h.translator.backgroundTasks.hidesFromChildWork('call_bg')).toBe(false)
    h.update(chunk('msg_wake', 'Done.'), 500)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(550), 550))).toMatchObject([
      { taskId: 'call_bg', state: 'unverifiable', settledAt: 550 }
    ])

    const { markers } = acpRelayWorkMarkers('opencode2')
    const shellLine = rpcUpdate(shellUpdate('call_2', { status: 'running', shellID: 'sh_2' }))
    const empty = acpRelayOpenWork({ tasks: [], subagents: [] })
    const daemonWork = new ProviderRelayOpenWork(
      acpRelayOpenWork({ tasks: [], wakeTasks: ['sh_1'], subagents: [] })
    )
    for (const change of new ProviderRelayWorkReader(markers).read(shellLine)) {
      daemonWork.apply(change)
    }
    expect(daemonWork.busy).toBe(true)
    expect(daemonWork.keys(true)['wake-task']).toEqual([['sh_1'], ['sh_2']])
    const carried = new ProviderRelayCarriedWork(markers)
    carried.take(daemonWork.keys(true))
    expect(carried.merge(empty)).toEqual({ task: [], subagent: [] })

    // Detached wake-task skips 15m idle-stop (keeping shell alive) but is still bounded by 24h cap.
    vi.useFakeTimers()
    try {
      const cap = new ProviderRelayDetachedCap(() => {})
      const runCap = (
        open: Record<string, string[][]>,
        idleStopMs: number | null,
        pending = 0,
        steps: [string, boolean?][] = []
      ) => {
        const stop = vi.fn()
        let live = true
        let ref: CappableRelay | null = null
        const idle = new ProviderRelayIdleStop({
          attached: () => false,
          live: () => live,
          pendingCount: () => pending,
          unacked: () => [],
          stop,
          unread: () => false,
          idleUnread: () => ref && cap.idleUnread(ref)
        })
        const relay: CappableRelay = {
          relayId: 'r1',
          get live() {
            return live
          },
          attachedClientId: null,
          idleStopPolicy: idle,
          stoppedBy: null,
          close: async () => {
            live = false
          }
        }
        ref = relay
        idle.arm({ idleStopMs, markers: [...markers], open })
        cap.detached(relay)
        for (const [line, drop] of steps) {
          if (drop) {
            pending = 0
          }
          idle.observeAgentLine(line)
        }
        vi.advanceTimersByTime(15 * 60_000)
        expect(stop).not.toHaveBeenCalled()
        expect(relay.live).toBe(true)
        vi.advanceTimersByTime(RELAY_DETACHED_CAP_MS)
        return relay.stoppedBy
      }
      const wakeOpen = acpRelayOpenWork({ tasks: [], wakeTasks: ['sh_1'], subagents: [] })
      const endLine = JSON.stringify({ jsonrpc: '2.0', id: 7, result: { stopReason: 'end_turn' } })
      expect([
        runCap(wakeOpen, 15 * 60_000),
        runCap(empty, 15 * 60_000, 0, [[shellLine]]),
        runCap(empty, null, 1, [[shellLine], [endLine, true]])
      ]).toEqual(['cap', 'cap', 'cap'])
      cap.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it('gates start-only wake-task markers and open work by daemon providerRelayUnendableCap', () => {
    const markers = acpRelayWorkMarkers('opencode2')
    const droidMarkers = acpRelayWorkMarkers('droid')
    const wakeOnlyOpen = acpRelayOpenWork({ tasks: [], wakeTasks: ['sh_1'], subagents: [] })
    const mixedOpen = acpRelayOpenWork({
      tasks: ['call_1'],
      wakeTasks: ['sh_1'],
      subagents: ['child_1']
    })

    // Pre-update daemon (v73): strips start-only wake-task markers and open work, keeps endable/markerless work.
    const preUpdateAttach = policyForDaemon(policyFor(markers), {})
    const preUpdateWakeOnly = policyForDaemon(policyFor(markers, wakeOnlyOpen), {})
    const preUpdateMixed = policyForDaemon(policyFor(markers, mixedOpen), {})
    const preUpdateDroid = policyForDaemon(
      policyFor(droidMarkers, { task: [], subagent: [], unknown: [['subagent']] }),
      {}
    )

    expect(preUpdateAttach.markers.some((m) => m.group === 'wake-task')).toBe(false)
    expect(preUpdateWakeOnly.markers.some((m) => m.group === 'wake-task')).toBe(false)
    expect(preUpdateWakeOnly.open).toEqual({ task: [], subagent: [] })
    expect(preUpdateMixed.open).toEqual({ task: [['call_1']], subagent: [['child_1']] })
    expect(preUpdateDroid.open).toEqual({ task: [], subagent: [], unknown: [['subagent']] })

    // Current daemon (v74): advertises providerRelayUnendableCap and receives the policy unchanged.
    const fullPolicy = policyFor(markers, wakeOnlyOpen)
    const currentPolicy = policyForDaemon(fullPolicy, { providerRelayUnendableCap: true })
    expect(currentPolicy).toBe(fullPolicy)
    expect(currentPolicy.markers.some((m) => m.group === 'wake-task')).toBe(true)
    expect(currentPolicy.open).toEqual({
      task: [],
      'wake-task': [['sh_1']],
      subagent: []
    })

    // Cancelled and aborted child sessions close open subagent markers so they cannot pin idle eviction.
    const subagentWork = new ProviderRelayOpenWork(
      acpRelayOpenWork({ tasks: [], subagents: ['c1', 'c2'] })
    )
    const reader = new ProviderRelayWorkReader(markers.markers)
    for (const [id, status] of [
      ['c1', 'cancelled'],
      ['c2', 'aborted']
    ] as const) {
      const line = JSON.stringify({
        jsonrpc: '2.0',
        method: 'opencode/session/child_update',
        params: {
          rootSessionId: SESSION,
          childSessionId: id,
          parentSessionId: SESSION,
          type: 'status',
          status
        }
      })
      for (const change of reader.read(line)) {
        subagentWork.apply(change)
      }
    }
    expect(subagentWork.busy).toBe(false)
  })

  it('settles observed-local wake-pinned shells when their pid exits across turns, failures, and handoffs', () => {
    const pidStates = new Map<number, AcpLocalPidProbeResult>([
      [1001, 'alive'],
      [1002, 'alive'],
      [1003, 'alive'],
      [1004, 'alive'],
      [2001, 'alive'],
      [2002, 'alive'],
      [4001, 'exited'],
      [4002, 'unknown']
    ])
    const h = createHarness(OPENCODE_DIALECT, (pid) => pidStates.get(pid) ?? 'exited')

    // Turn 1: sh_t1 exits mid-turn, sh_t2 exits in turn 2, sh_live stays running,
    // sh_remote (ESRCH at pin time) and sh_eperm (unknown at pin time) are never tracked as local.
    h.translator.openPrompt('msg-1', 100)
    for (const [callId, shellID, pid] of [
      ['call_t1', 'sh_t1', 1001],
      ['call_t2', 'sh_t2', 1002],
      ['call_live', 'sh_live', 1003],
      ['call_err', 'sh_err', 1004],
      ['call_remote', 'sh_remote', 4001],
      ['call_eperm', 'sh_eperm', 4002]
    ] as const) {
      startCall(h, callId, { command: shellID, background: true }, 110)
      h.update(shellUpdate(callId, { status: 'running', shellID, pid }), 115)
    }
    // Start a call that hands off at turn 1 end before its running receipt arrives.
    startCall(h, 'call_handoff', { command: 'handed-off', background: true }, 118)

    pidStates.set(1001, 'exited')
    const turn1End = h.apply(
      h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200),
      200
    )
    expect(h.blocks(turn1End)).toContainEqual(
      expect.objectContaining({ taskId: 'sh_t1', state: 'unverifiable', settledAt: 200 })
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual([
      'sh_t2',
      'sh_live',
      'sh_err',
      'sh_remote',
      'sh_eperm',
      'call_handoff'
    ])

    // Turn 2: call_handoff receives its running receipt with pid, sh_t2 (pinned in turn 1) exits,
    // and both call_handoff and sh_direct exit before turn 2 ends.
    h.translator.openPrompt('msg-2', 300)
    h.update(
      shellUpdate('call_handoff', { status: 'running', shellID: 'sh_handoff', pid: 2001 }),
      310
    )
    startCall(h, 'call_direct', { command: 'direct', background: true }, 312)
    h.update(
      shellUpdate('call_direct', { status: 'running', shellID: 'sh_direct', pid: 2002 }),
      315
    )
    // A subsequent running poll omitting pid preserves the previously observed local pid.
    h.update(shellUpdate('call_poll_t2', { status: 'running', shellID: 'sh_t2' }), 320)

    pidStates.set(1002, 'exited')
    pidStates.set(2001, 'exited')
    pidStates.set(2002, 'exited')
    const turn2End = h.apply(
      h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 400),
      400
    )
    expect(h.blocks(turn2End)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ taskId: 'sh_t2', state: 'unverifiable', settledAt: 400 }),
        expect.objectContaining({ taskId: 'call_handoff', state: 'unverifiable', settledAt: 400 }),
        expect.objectContaining({ taskId: 'sh_direct', state: 'unverifiable', settledAt: 400 })
      ])
    )
    expect(h.translator.backgroundTasks.runningIds).toEqual([
      'sh_live',
      'sh_err',
      'sh_remote',
      'sh_eperm'
    ])

    // Turn 3 (failed): late terminal polls promote both direct and handed-off settled shells to done,
    // and an error turn end settles exited local pids while preserving live/non-local ones.
    h.translator.openPrompt('msg-3', 500)
    expect(
      h.taskBlocks(
        shellUpdate('call_late_1', { shellID: 'sh_t2', status: 'completed', exit: 0 }),
        510
      )
    ).toMatchObject([{ taskId: 'sh_t2', state: 'done', settledAt: 510 }])
    expect(
      h.taskBlocks(
        shellUpdate('call_late_2', { shellID: 'sh_handoff', status: 'completed', exit: 0 }),
        520
      )
    ).toMatchObject([{ taskId: 'call_handoff', state: 'done', settledAt: 520 }])

    pidStates.set(1004, 'exited')
    const turn3End = h.apply(h.translator.promptResult('msg-3', { stopReason: 'error' }, 550), 550)
    expect(h.blocks(turn3End)).toMatchObject([
      { taskId: 'sh_err', state: 'unverifiable', settledAt: 550 }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_live', 'sh_remote', 'sh_eperm'])

    // Turn 4 (cancelled): settles exited local pids while keeping non-local shells working.
    h.translator.openPrompt('msg-4', 600)
    pidStates.set(1003, 'exited')
    const turn4End = h.apply(
      h.translator.promptResult('msg-4', { stopReason: 'cancelled' }, 650),
      650
    )
    expect(h.blocks(turn4End)).toMatchObject([
      { taskId: 'sh_live', state: 'unverifiable', settledAt: 650 }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_remote', 'sh_eperm'])

    // Without a local pid probe wired, pid-bearing shells stay live across turn end.
    const unprobed = createHarness(OPENCODE_DIALECT)
    unprobed.translator.openPrompt('msg-u', 700)
    startCall(unprobed, 'call_u', { command: 'remote', background: true }, 710)
    unprobed.update(
      shellUpdate('call_u', { status: 'running', shellID: 'sh_u', pid: 999_999_999 }),
      715
    )
    expect(
      unprobed.blocks(
        unprobed.apply(
          unprobed.translator.promptResult('msg-u', { stopReason: 'end_turn' }, 720),
          720
        )
      )
    ).toEqual([])
    expect(unprobed.translator.backgroundTasks.runningIds).toEqual(['sh_u'])
  })

  it('settles a wake-pinned shell from an opencode/shell completion notice with its real outcome', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 100, 'call_bg', 'sh_1', 'sleep 150 && echo done')
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    // The notice alone settles the row without waiting for the next reactive wake.
    const notice = (payload: Record<string, unknown>, at: number) =>
      h.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/shell': payload } }, at)
    notice({ shellID: 'sh_1', state: 'completed', exit: 0 }, 300)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])

    // A notice arriving after the wake already settled the pin upgrades unverifiable to the real outcome.
    const late = createHarness()
    late.translator.openPrompt('msg-1', 10)
    launchShell(late, 100, 'call_bg', 'sh_late')
    late.apply(late.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    late.update(chunk('msg_wake', 'Continuing.'), 1_000)
    late.apply(late.translator.endAgentTurn(1_100), 1_100)
    expect(late.translator.backgroundTasks.runningIds).toEqual([])
    const upgraded = late.update(
      {
        sessionUpdate: 'session_info_update',
        _meta: { 'opencode/shell': { shellID: 'sh_late', state: 'completed', exit: 0 } }
      },
      1_200
    )
    expect(late.blocks(upgraded)).toMatchObject([
      { taskId: 'sh_late', state: 'done', settledAt: 1_200 }
    ])
  })

  it('maps notice outcomes to blocked and idle and ignores unknown shells, non-notices, and malformed payloads', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 20, 'call_a', 'sh_ok')
    launchShell(h, 30, 'call_b', 'sh_fail')
    launchShell(h, 40, 'call_c', 'sh_kill')
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 50), 50)

    const notice = (payload: Record<string, unknown>, at: number) =>
      h.blocks(
        h.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/shell': payload } }, at)
      )
    notice({ shellID: 'sh_fail', state: 'failed', exit: 2 }, 60)
    notice({ shellID: 'sh_kill', killed: true }, 70)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_ok'])
    notice({ shellID: 'sh_ok', state: 'completed', exit: 0 }, 80)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])

    // Untracked shell ids and non-notice updates never mint rows.
    expect(notice({ shellID: 'sh_unknown', state: 'completed', exit: 0 }, 90)).toEqual([])
    expect(
      h.update({ sessionUpdate: 'session_info_update', _meta: { 'unrelated/meta': true } }, 95)
    ).toEqual([])
    expect(
      h.blocks(
        h.update(
          {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'm',
            content: { type: 'text', text: 'noise' }
          },
          97
        )
      )
    ).toEqual([])
    // Malformed notice payloads are swallowed without touching tracked tasks.
    expect(
      h.update(
        {
          sessionUpdate: 'session_info_update',
          _meta: { 'opencode/shell': { state: 'completed' } }
        },
        99
      )
    ).toEqual([])
  })
})
