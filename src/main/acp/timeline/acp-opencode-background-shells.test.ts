import { describe, expect, it } from 'vitest'
import { isBackgroundTaskBlock } from '#shared/native-chat/native-chat-types'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ProviderRelayWorkReader } from '../../daemon/provider-relay/provider-relay-work-markers'
import {
  opencodeToolBackgroundTasks,
  opencodeToolReceiptRunning
} from '../acp-dialects/opencode-background-shells'
import { AcpLiveChildWork } from '../journal/acp-live-child-work'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'
import { acpRelayWorkMarkers } from '../process/acp-relay-work-markers'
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

  it('settles an idle wake-pinned shell once its observed local process exits, without another turn', () => {
    let probed: AcpLocalPidProbeResult = 'alive'
    const h = createHarness(OPENCODE_DIALECT, () => probed)
    h.translator.openPrompt('msg-1', 10)
    launchShell(h, 20)
    h.apply(h.translator.promptResult('msg-1', { stopReason: 'end_turn' }, 100), 100)
    const reconcile = (at: number) =>
      h.blocks(h.apply(h.translator.backgroundTasks.expireWakePinned(at, SESSION), at))

    expect(reconcile(200)).toEqual([])
    probed = 'unknown'
    expect(reconcile(300)).toEqual([])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_1'])

    probed = 'exited'
    expect(reconcile(400)).toMatchObject([
      { taskId: 'sh_1', state: 'unverifiable', settledAt: 400 }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual([])
  })

  it('skips background-task rows for orchestration worker-start and check --wait shells', () => {
    const h = createHarness()
    h.translator.openPrompt('msg-1', 10)
    expect(
      h.blocks(
        launchShell(
          h,
          100,
          'call_ws',
          'sh_ws',
          'orca orchestration worker-start --worktree new-child --spec "fix"'
        )
      )
    ).toEqual([])
    expect(
      h.blocks(launchShell(h, 120, 'call_wait', 'sh_wait', 'orca orchestration check --wait'))
    ).toEqual([])
    expect(h.blocks(launchShell(h, 140, 'call_ordinary', 'sh_ord', 'gh run watch'))).toMatchObject([
      { taskId: 'sh_ord', state: 'working', kind: 'command', label: 'gh run watch' }
    ])
    expect(h.translator.backgroundTasks.runningIds).toEqual(['sh_ord'])
  })
})
