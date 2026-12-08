import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  PI_RPC_MAX_DIALOG_BYTES,
  PI_RPC_MAX_PENDING_DIALOGS,
  PiRpcDialogCallbacks
} from './rpc-dialog-callbacks'

function harness(send?: (frame: JsonlRpcRecord) => Promise<void>) {
  const transitions: unknown[] = []
  const sent: JsonlRpcRecord[] = []
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: (transition) => {
        transitions.push(transition)
        return { accepted: true }
      }
    },
    sessionId: 'pi-dialog-test',
    agent: 'pi',
    generation: 'gen-1',
    namespace: 'pi-dialog-test',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: () => {}
  })
  lane.apply([{ type: 'turn.open', turn: 'run:gen-1:1', at: 1 }])
  transitions.length = 0
  const dialogs = new PiRpcDialogCallbacks(
    lane,
    async (frame) => {
      sent.push(frame)
      await send?.(frame)
    },
    () => {},
    null,
    () => {}
  )
  return { transitions, sent, dialogs }
}

describe('PiRpcDialogCallbacks size and count budget', () => {
  it('cancels dialogs over 512 KiB (body or extra fields) live and on replay without opening them', () => {
    const oversizedBody: JsonlRpcRecord = {
      type: 'extension_ui_request',
      id: 'big-body',
      method: 'confirm',
      title: 'Huge',
      message: 'x'.repeat(PI_RPC_MAX_DIALOG_BYTES)
    }
    const oversizedExtra: JsonlRpcRecord = {
      type: 'extension_ui_request',
      id: 'big-extra',
      method: 'confirm',
      title: 'Small',
      extra: 'y'.repeat(PI_RPC_MAX_DIALOG_BYTES)
    }

    // Live pass: both are cancelled on sight, never opened, with a single warning status row.
    const live = harness()
    live.dialogs.receive(oversizedBody)
    live.dialogs.receive(oversizedExtra)
    expect(live.sent).toEqual([
      { type: 'extension_ui_response', id: 'big-body', cancelled: true },
      { type: 'extension_ui_response', id: 'big-extra', cancelled: true }
    ])
    expect(live.transitions).toHaveLength(1)
    expect(JSON.stringify(live.transitions[0])).toContain('"kind":"status"')
    expect(JSON.stringify(live.transitions[0])).not.toContain('"kind":"approval"')

    // Replay pass (fresh instance after restart): still cancelled on sight, never opened.
    const replay = harness()
    replay.dialogs.receive(oversizedBody)
    expect(replay.sent).toEqual([
      { type: 'extension_ui_response', id: 'big-body', cancelled: true }
    ])
    expect(replay.transitions).toHaveLength(1)
    expect(JSON.stringify(replay.transitions[0])).not.toContain('"kind":"approval"')
  })

  it('cancels dialogs past the 32-dialog or 512 KiB total app budget and ignores set_editor_text', () => {
    const h = harness()
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'dec-1',
      method: 'set_editor_text',
      text: 'hello'
    })
    expect(h.sent).toEqual([])
    expect(h.transitions).toEqual([])

    for (let i = 0; i < PI_RPC_MAX_PENDING_DIALOGS; i += 1) {
      h.dialogs.receive({
        type: 'extension_ui_request',
        id: `d-${i}`,
        method: 'confirm',
        title: `Dialog ${i}`
      })
    }
    expect(h.sent).toEqual([])
    expect(h.transitions).toHaveLength(PI_RPC_MAX_PENDING_DIALOGS)

    // 33rd dialog is cancelled on sight before serializing its payload, and duplicate live id still throws.
    expect(() =>
      h.dialogs.receive({
        type: 'extension_ui_request',
        id: 'd-0',
        method: 'confirm',
        title: 'Duplicate'
      })
    ).toThrow('Pi dialog identity or capacity violation')
    const unserializable = {
      toJSON() {
        throw new Error('Count-rejected dialog must not be serialized')
      }
    }
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'd-overflow',
      method: 'confirm',
      title: 'Overflow',
      payload: unserializable
    })
    expect(h.sent).toEqual([{ type: 'extension_ui_response', id: 'd-overflow', cancelled: true }])
    expect(h.transitions).toHaveLength(PI_RPC_MAX_PENDING_DIALOGS + 1)
    expect(JSON.stringify(h.transitions.at(-1))).toContain('"kind":"status"')

    // Total pending bytes budget (512 KiB): 3rd 200 KiB dialog is cancelled on sight.
    const byBytes = harness()
    const chunk = 'z'.repeat(200 * 1024)
    byBytes.dialogs.receive({
      type: 'extension_ui_request',
      id: 'b-1',
      method: 'confirm',
      title: '1',
      message: chunk
    })
    byBytes.dialogs.receive({
      type: 'extension_ui_request',
      id: 'b-2',
      method: 'confirm',
      title: '2',
      message: chunk
    })
    byBytes.dialogs.receive({
      type: 'extension_ui_request',
      id: 'b-3',
      method: 'confirm',
      title: '3',
      message: chunk
    })
    expect(byBytes.sent).toEqual([{ type: 'extension_ui_response', id: 'b-3', cancelled: true }])
  })

  it('keeps a same-id dialog and the byte budget when the turn ends while an answer is sending', async () => {
    let releaseAnswer = (): void => {}
    const h = harness((frame) =>
      frame.cancelled
        ? Promise.resolve()
        : new Promise((resolve) => {
            releaseAnswer = resolve
          })
    )
    const chunk = 'z'.repeat(300 * 1024)
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'd-1',
      method: 'confirm',
      title: 'First',
      message: chunk
    })
    const itemId = agentJournalItemKey(
      createLegacyProviderTimelineIdentityScheme({
        agent: 'pi',
        sessionId: 'pi-dialog-test'
      }).request({ generation: 'gen-1', key: 'd-1', incarnation: 1 })
    )
    const answering = h.dialogs.respond(itemId, { kind: 'option', optionId: 'yes' }, async () => {})
    await Promise.resolve()
    h.dialogs.cancelAll()
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'd-1',
      method: 'confirm',
      title: 'Second',
      message: chunk
    })
    releaseAnswer()
    await answering

    expect(h.dialogs.hasPending).toBe(true)
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'd-2',
      method: 'confirm',
      title: 'Third',
      message: chunk
    })
    expect(h.sent.at(-1)).toEqual({ type: 'extension_ui_response', id: 'd-2', cancelled: true })
  })
})

describe('PiRpcDialogCallbacks withdrawal cause', () => {
  it('records that the agent ended for dialogs its exit closed', () => {
    const h = harness()
    h.dialogs.receive({ type: 'extension_ui_request', id: 'd-1', method: 'confirm', title: 'Go?' })
    h.dialogs.close()
    expect(h.transitions.at(-1)).toMatchObject({
      steps: [{ resolution: { kind: 'request-withdrawn', cause: 'agentEnded' } }]
    })
  })
})

describe('PiRpcDialogCallbacks tool approval requests', () => {
  it('bridges extension_ui_request tool_approval and tool_approval_request to approval prompts', async () => {
    const h = harness()
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'ext-approve-1',
      method: 'tool_approval',
      toolName: 'bash',
      command: 'rm -rf dist',
      path: '/tmp/repo'
    })
    h.dialogs.receive({
      type: 'tool_approval_request',
      id: 'rpc-approve-1',
      toolName: 'edit',
      path: 'src/index.ts',
      diff: '- a\n+ b',
      allowAlways: false
    })

    expect(h.transitions).toHaveLength(2)
    expect(JSON.stringify(h.transitions[0])).toContain('"kind":"approval"')
    expect(JSON.stringify(h.transitions[0])).toContain('"intent":"allow_always"')
    expect(JSON.stringify(h.transitions[1])).not.toContain('"intent":"allow_always"')

    const firstItemId = agentJournalItemKey(
      createLegacyProviderTimelineIdentityScheme({
        sessionId: 'pi-dialog-test',
        agent: 'pi'
      }).request({
        generation: 'gen-1',
        key: 'ext-approve-1',
        incarnation: 1
      })
    )
    await h.dialogs.respond(firstItemId, { kind: 'option', optionId: 'allow_once' }, async () => {})
    expect(h.sent).toEqual([
      {
        type: 'extension_ui_response',
        id: 'ext-approve-1',
        decision: 'allow_once',
        approved: true
      }
    ])

    h.dialogs.cancelAll()
    expect(h.sent).toEqual([
      {
        type: 'extension_ui_response',
        id: 'ext-approve-1',
        decision: 'allow_once',
        approved: true
      },
      {
        type: 'tool_approval_response',
        id: 'rpc-approve-1',
        cancelled: true
      }
    ])
    expect(h.dialogs.hasPending).toBe(false)
  })
})
