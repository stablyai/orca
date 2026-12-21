import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { createAgentStatusExtensionHarness } from '../managed-extensions/agent-status/agent-status-extension-test-harness'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { PI_SUBAGENT_SNAPSHOT_MAX_BYTES } from './rpc-subagent-snapshot'

const RUN = '8ce430c9-0bf8-4b04-b571-5628713f4146'

// Shaped like pi-subagents v0.90's RPC widget for one background `delegate` run.
function widget(state: string, activity: Record<string, unknown>, id = RUN): JsonlRpcRecord {
  const step = {
    id: 'step:0',
    kind: 'step',
    label: 'ls read sleep',
    state,
    activity,
    agent: 'delegate',
    model: 'together/deepseek-ai/DeepSeek-V4.1-Flash-1017'
  }
  const snapshot = {
    kind: 'pi-subagents.async-status-snapshot',
    version: 1,
    generatedAt: 1,
    runs: [{ id, kind: 'subagent', label: 'delegate', state, activity, children: [step] }]
  }
  return {
    type: 'extension_ui_request',
    id: `w-${Math.random()}`,
    method: 'setWidget',
    widgetKey: 'subagent-async',
    widgetLines: [`PI_SUBAGENT_ASYNC_JSON:${JSON.stringify(snapshot)}`]
  }
}

async function harness() {
  const items: Record<string, unknown>[] = []
  const evidence: AgentChildWorkEvidence[] = []
  const sent: JsonlRpcRecord[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: (transition) => {
        for (const step of transition.steps) {
          items.push(JSON.parse(JSON.stringify(step)))
        }
        return { accepted: true }
      }
    },
    sessionId: 'pi-progress-test',
    agent: 'pi',
    generation: 'gen-1',
    namespace: 'pi-progress-test',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  const dialogs = new PiRpcDialogCallbacks(
    lane,
    async (frame) => {
      sent.push(frame)
    },
    () => {},
    null,
    (edges) => evidence.push(...edges)
  )
  const extension = createAgentStatusExtensionHarness({
    kind: 'pi',
    env: { ORCA_STRUCTURED_SESSION: '1' }
  })
  await extension.callHook(
    'session_start',
    {},
    {
      hasUI: true,
      ui: {
        setStatus: (statusKey, statusText) =>
          dialogs.receive({
            type: 'extension_ui_request',
            method: 'setStatus',
            statusKey,
            statusText
          })
      }
    }
  )
  const rows = () => items.filter((item) => JSON.stringify(item).includes('pi-subagent-progress'))
  return { dialogs, extension, evidence, sent, rows }
}

describe('Pi background subagent progress', () => {
  it('draws only rostered runs, as the child, and never leaves an ended run reading as live', async () => {
    const h = await harness()

    // A run this session's roster never listed is another owner's: nothing attaches to it.
    h.dialogs.receive(widget('running', { currentTool: 'bash', turnCount: 1, toolCount: 1 }))
    expect(h.rows()).toEqual([])

    h.extension.emitPiEvent('subagent:async-started', {
      id: RUN,
      agent: 'delegate',
      description: 'ls read sleep',
      toolCallId: 'call_spawn_1'
    })
    await Promise.resolve()
    h.dialogs.receive(widget('running', { currentTool: 'bash', turnCount: 4, toolCount: 4 }))

    const live = h.rows()
    expect(live).toHaveLength(1)
    expect(JSON.stringify(live[0])).toContain('"text":"Running bash · 4 turns · 4 tool calls"')
    expect(live[0]?.options).toMatchObject({
      agentId: RUN,
      producerKind: 'agent',
      providerParentRef: 'call_spawn_1',
      turnScope: { kind: 'thread' }
    })
    expect(h.evidence).toContainEqual(
      expect.objectContaining({
        type: 'operation',
        childId: RUN,
        operation: expect.objectContaining({ toolName: 'bash' }),
        model: 'together/deepseek-ai/DeepSeek-V4.1-Flash-1017'
      })
    )

    // The roster reports the stop before any terminal snapshot does.
    h.extension.emitPiEvent('subagent:async-complete', {
      id: RUN,
      success: false,
      state: 'stopped'
    })
    await Promise.resolve()
    const ended = h.rows().at(-1)
    expect(JSON.stringify(ended)).toContain('"text":"Stopped · 4 turns · 4 tool calls"')

    // A lingering snapshot of the settled run cannot relight it.
    const before = h.rows().length
    h.dialogs.receive(widget('running', { currentTool: 'read', turnCount: 5, toolCount: 5 }))
    expect(h.rows()).toHaveLength(before)
    expect(h.sent).toEqual([])
  })

  it('keeps a run that ended before its first snapshot from being drawn as live', async () => {
    const h = await harness()
    h.extension.emitPiEvent('subagent:async-started', { id: RUN, agent: 'delegate' })
    await Promise.resolve()
    h.extension.emitPiEvent('subagent:async-complete', {
      id: RUN,
      success: true,
      state: 'complete'
    })
    await Promise.resolve()

    h.dialogs.receive(widget('running', { currentTool: 'bash', turnCount: 1, toolCount: 1 }))
    expect(h.rows()).toEqual([])
  })

  it('never draws a run that left the roster, even after its settlement is forgotten', async () => {
    const h = await harness()
    const end = async (id: string) => {
      h.extension.emitPiEvent('subagent:async-started', { id, agent: 'delegate' })
      await Promise.resolve()
      h.extension.emitPiEvent('subagent:async-complete', { id, success: true, state: 'complete' })
      await Promise.resolve()
    }
    await end(RUN)
    // More endings than the settled set keeps, all still within the roster's memory of listed ids.
    for (let index = 0; index < 300; index += 1) {
      await end(`${RUN.slice(0, -4)}${index.toString(16).padStart(4, '0')}`)
    }

    h.dialogs.receive(widget('running', { currentTool: 'bash', turnCount: 1, toolCount: 1 }))
    expect(h.rows()).toEqual([])
  })

  it('refines a run that left the roster unexplained once its real ending arrives', async () => {
    const h = await harness()
    h.extension.emitPiEvent('subagent:async-started', { id: RUN, agent: 'delegate' })
    await Promise.resolve()
    h.dialogs.receive(widget('running', { currentTool: 'bash', turnCount: 5, toolCount: 5 }))

    // The runner's exit prunes the child before pi-subagents says how it went.
    h.extension.emitPiEvent('subagent:process-terminal', { runId: RUN })
    await Promise.resolve()
    expect(JSON.stringify(h.rows().at(-1))).toContain('"text":"Ended · 5 turns · 5 tool calls"')

    h.extension.emitPiEvent('subagent:async-complete', {
      id: RUN,
      success: true,
      state: 'complete'
    })
    await Promise.resolve()
    const refined = h.rows().at(-1)
    expect(JSON.stringify(refined)).toContain('"text":"Completed · 5 turns · 5 tool calls"')

    // Refined once; a lingering snapshot still cannot relight it.
    const before = h.rows().length
    h.dialogs.receive(widget('running', { currentTool: 'read', turnCount: 6, toolCount: 6 }))
    expect(h.rows()).toHaveLength(before)
  })

  it('consumes malformed and oversized widgets without drawing or answering them', async () => {
    const h = await harness()
    h.extension.emitPiEvent('subagent:async-started', { id: RUN, agent: 'delegate' })
    await Promise.resolve()
    const frames: JsonlRpcRecord[] = [
      { ...widget('running', {}), widgetLines: ['PI_SUBAGENT_ASYNC_JSON:{not json'] },
      {
        ...widget('running', {}),
        widgetLines: [`PI_SUBAGENT_ASYNC_JSON:"${'x'.repeat(PI_SUBAGENT_SNAPSHOT_MAX_BYTES)}"`]
      },
      {
        ...widget('running', {}),
        widgetLines: ['PI_SUBAGENT_ASYNC_JSON:{"kind":"other","runs":[]}']
      },
      // Under the cap in UTF-16 units, about 2x over it in UTF-8 bytes.
      widget('running', { note: '界'.repeat(20_000) })
    ]
    for (const frame of frames) {
      h.dialogs.receive(frame)
    }
    expect(h.rows()).toEqual([])
    expect(h.sent).toEqual([])
  })
})
