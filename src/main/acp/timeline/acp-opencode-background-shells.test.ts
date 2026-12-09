import { describe, expect, it, vi } from 'vitest'
import { isBackgroundTaskBlock } from '../../../shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ProviderRelayCarriedWork } from '../../provider-relay/provider-relay-carried-work'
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

function createHarness(dialect = OPENCODE_DIALECT) {
  const translator = new AcpTimelineTranslator({ sessionId: SESSION, dialect })
  const childWork = new AcpLiveChildWork(
    () => ({ subagents: false, backgroundTasks: false }),
    (taskId) => translator.backgroundTasks.hidesFromChildWork(taskId)
  )
  const evidence: AgentChildWorkEvidence[] = []
  const apply = (events: ProviderTimelineEvent[], at: number) => {
    evidence.push(...childWork.subagents(translator.backgroundTasks.drainRemovals()))
    for (const event of events) {
      evidence.push(...childWork.tasks(event, at))
    }
    return events
  }
  const update = (body: Record<string, unknown>, at: number) =>
    apply(translator.notification('session/update', { sessionId: SESSION, update: body }, at), at)
  const blocks = (events: ProviderTimelineEvent[]) =>
    events.flatMap((event) =>
      event.type === 'item.update' && event.body.kind === 'message'
        ? event.body.blocks.filter(isBackgroundTaskBlock)
        : []
    )
  return { translator, childWork, evidence, apply, update, blocks }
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

function launchShell(
  h: ReturnType<typeof createHarness>,
  at: number,
  { callId = 'call_bg', shellId = 'sh_1', command = 'gh run watch' } = {}
) {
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
    expect(opencodeToolReceiptRunning(running)).toBe('sh_1')
    expect(opencodeToolBackgroundTasks(running, tool, 10)).toEqual([
      expect.objectContaining({ taskId: 'sh_1', state: 'working', wakePinned: true, startedAt: 10 })
    ])

    // Precedence: killed -> idle > failed/non-zero exit -> blocked > completed/exit 0 -> done.
    expect(
      opencodeToolBackgroundTasks(
        shellUpdate('call_1', { shellID: 'sh_1', killed: true, status: 'failed', exit: 137 }),
        tool
      )
    ).toEqual([expect.objectContaining({ taskId: 'sh_1', state: 'idle', knownOnly: true })])
    expect(
      opencodeToolBackgroundTasks(
        shellUpdate('call_1', { shellID: 'sh_1', status: 'completed', exit: 2 }),
        tool
      )
    ).toEqual([expect.objectContaining({ taskId: 'sh_1', state: 'blocked', knownOnly: true })])
    expect(
      opencodeToolBackgroundTasks(shellUpdate('call_1', { shellID: 'sh_1', exit: 0 }), tool)
    ).toEqual([expect.objectContaining({ taskId: 'sh_1', state: 'done', knownOnly: true })])
    expect(
      opencodeToolBackgroundTasks(
        shellUpdate('call_1', { shellID: 'sh_1', status: 'running' }, 'failed'),
        tool
      )
    ).toEqual([])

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

    expect(h.blocks(launchShell(h, 100))).toEqual([
      expect.objectContaining({
        taskId: 'sh_1',
        state: 'working',
        kind: 'command',
        parentToolUseId: 'call_bg',
        label: 'gh run watch',
        startedAt: 101
      })
    ])
    expect(h.evidence[0]).toMatchObject({
      type: 'live',
      child: { handle: { id: 'acp-task:sh_1' }, state: 'working', description: 'gh run watch' }
    })

    expect(
      h.blocks(h.update(shellUpdate('call_poll', { status: 'running', shellID: 'sh_1' }), 150))
    ).toEqual([
      expect.objectContaining({
        taskId: 'sh_1',
        state: 'working',
        parentToolUseId: 'call_bg',
        startedAt: 101
      })
    ])

    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 200), 200)
    // Dropped late chunks and passive usage frames must not mint a wake or settle sh_1.
    h.update(chunk('agent-msg-1', 'late noise'), 300)
    h.update({ sessionUpdate: 'usage_update', used: 100, size: 200_000 }, 400)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    h.update(chunk('msg_wake', 'Finished.'), 1_000)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(1_100), 1_100))).toEqual([
      expect.objectContaining({
        taskId: 'sh_1',
        state: 'unverifiable',
        startedAt: 101,
        settledAt: 1_100
      })
    ])
    expect(h.evidence.at(-1)).toEqual({
      type: 'removed',
      observedAt: 1_100,
      handle: { idKind: 'task_id', id: 'acp-task:sh_1' }
    })
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
    expect(h.childWork.restated(1_150)).toEqual([])

    // Monotonicity: stale running poll is dropped; same-state settled enrichment still passes.
    expect(
      h.blocks(
        h.update(shellUpdate('call_poll_stale', { status: 'running', shellID: 'sh_1' }), 1_200)
      )
    ).toEqual([])
    expect(
      h.blocks(
        h.translator.backgroundTasks.translate(
          [{ taskId: 'sh_1', state: 'unverifiable', summary: 'enriched' }],
          { thread: SESSION }
        )
      )
    ).toEqual([
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', summary: 'enriched' })
    ])
  })

  it('keeps wake-confirmed and newly launched shells alive across wake end and settles on cancelled wake', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 100, { callId: 'call_1', shellId: 'sh_1', command: 'sleep 60' })
    launchShell(h, 110, { callId: 'call_2', shellId: 'sh_2', command: 'npm run dev' })
    launchShell(h, 120, { callId: 'call_3', shellId: 'sh_3', command: 'vitest' })

    expect(
      h.blocks(
        h.update(shellUpdate('call_wait', { shellID: 'sh_1', status: 'running' }, 'failed'), 130)
      )
    ).toEqual([])
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'cancelled' }, 200, 'steer'), 200)
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1', 'sh_2', 'sh_3'])

    h.update(chunk('msg_wake', 'Checking shells.'), 300)
    expect(
      h.blocks(
        h.update(
          shellUpdate('call_check_3', { shellID: 'sh_3', status: 'completed', exit: 0 }),
          310
        )
      )
    ).toEqual([expect.objectContaining({ taskId: 'sh_3', state: 'done', settledAt: 310 })])
    h.update(shellUpdate('call_poll_2', { shellID: 'sh_2', status: 'running' }), 320)
    launchShell(h, 330, { callId: 'call_4', shellId: 'sh_4', command: 'tail -f log' })

    expect(h.blocks(h.apply(h.translator.endAgentTurn(400), 400))).toEqual([
      expect.objectContaining({ taskId: 'sh_1', state: 'unverifiable', settledAt: 400 })
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_2', 'sh_4'])

    h.update(chunk('msg_wake_2', 'Stopped.'), 600)
    expect(
      h
        .blocks(h.apply(h.translator.endAgentTurn(650, 'cancelled', 'stop'), 650))
        .map((b) => [b.taskId, b.state])
    ).toEqual([
      ['sh_2', 'unverifiable'],
      ['sh_4', 'unverifiable']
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
      h.blocks(h.update(shellUpdate('call_bg', { status: 'running', shellID: 'sh_1' }), 300))
    ).toEqual([
      expect.objectContaining({ taskId: 'call_bg', state: 'working', label: 'gh run watch' })
    ])
    expect(h.childWork.restated(310)).toHaveLength(1)

    // Handed-off poll call finishing with sh_1 running metadata settles itself without clobbering call_bg.
    h.translator.openPrompt('msg-2', 320)
    startCall(h, 'call_poll', { shellID: 'sh_1' }, 330)
    h.apply(h.translator.promptResult('msg-2', { stopReason: 'end_turn' }, 340), 340)
    expect(
      h.blocks(h.update(shellUpdate('call_poll', { status: 'running', shellID: 'sh_1' }), 350))
    ).toEqual([expect.objectContaining({ taskId: 'call_poll', state: 'done', settledAt: 350 })])

    h.update(chunk('msg_wake', 'Done.'), 400)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(450), 450))).toEqual([
      expect.objectContaining({ taskId: 'call_bg', state: 'unverifiable', settledAt: 450 })
    ])
    expect(h.childWork.restated(460)).toEqual([])
    h.update(shellUpdate('call_bg', { status: 'running', shellID: 'sh_1' }), 500)
    expect(h.translator.ownership.tools.backgrounded.hasUnverified(501)).toBe(false)
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('restates wake-pinned shells cleanly across restart without leaking relay carried work', () => {
    const h = createHarness()
    const restated = h.translator.backgroundTasks.restate(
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
    expect(restated).not.toBeNull()
    expect(h.translator.backgroundTasks.hidesFromChildWork('call_bg')).toBe(false)

    h.update(chunk('msg_wake', 'Done.'), 500)
    expect(h.blocks(h.apply(h.translator.endAgentTurn(550), 550))).toEqual([
      expect.objectContaining({ taskId: 'call_bg', state: 'unverifiable', settledAt: 550 })
    ])

    const { markers } = acpRelayWorkMarkers('opencode2')
    const shellLine = rpcUpdate(shellUpdate('call_2', { status: 'running', shellID: 'sh_2' }))
    const daemonWork = new ProviderRelayOpenWork(
      acpRelayOpenWork({ tasks: [], wakeTasks: ['sh_1'], subagents: [] })
    )
    const reader = new ProviderRelayWorkReader(markers)
    for (const change of reader.read(shellLine)) {
      daemonWork.apply(change)
    }
    expect(daemonWork.busy).toBe(true)
    expect(daemonWork.keys(true)['wake-task']).toEqual([['sh_1'], ['sh_2']])

    const carried = new ProviderRelayCarriedWork(markers)
    carried.take(daemonWork.keys(true))
    expect(carried.merge(acpRelayOpenWork({ tasks: [], subagents: [] }))).toEqual({
      task: [],
      subagent: []
    })

    // Detached wake-task skips 15m idle-stop (keeping shell alive) but is still bounded by 24h cap.
    vi.useFakeTimers()
    try {
      const cap = new ProviderRelayDetachedCap(() => {})
      const runCap = (
        open: Record<string, string[][]>,
        idleStopMs: number | null,
        pending = 0,
        steps: { line: string; dropPending?: boolean }[] = []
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
        for (const step of steps) {
          if (step.dropPending) {
            pending = 0
          }
          idle.observeAgentLine(step.line)
        }
        vi.advanceTimersByTime(15 * 60_000)
        expect(stop).not.toHaveBeenCalled()
        expect(relay.live).toBe(true)
        vi.advanceTimersByTime(RELAY_DETACHED_CAP_MS)
        return relay.stoppedBy
      }
      const empty = acpRelayOpenWork({ tasks: [], subagents: [] })
      expect(
        runCap(acpRelayOpenWork({ tasks: [], wakeTasks: ['sh_1'], subagents: [] }), 15 * 60_000)
      ).toBe('cap')
      expect(runCap(empty, 15 * 60_000, 0, [{ line: shellLine }])).toBe('cap')
      expect(
        runCap(empty, null, 1, [
          { line: shellLine },
          {
            line: JSON.stringify({ jsonrpc: '2.0', id: 7, result: { stopReason: 'end_turn' } }),
            dropPending: true
          }
        ])
      ).toBe('cap')
      cap.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
