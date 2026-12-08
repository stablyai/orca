import { describe, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'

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
>>>>>>> 9c7e0c51503 (feat(pi): support interactive tool approval dialogs over JSON-RPC (#58047))
