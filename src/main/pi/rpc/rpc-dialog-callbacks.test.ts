import { describe, expect, it } from 'vitest'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { createLegacyProviderTimelineIdentityScheme } from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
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

describe('Pi question cards', () => {
  it('opens one card for the questions in an input placeholder and answers by option position', async () => {
    const h = harness()
    h.dialogs.receive({
      type: 'extension_ui_request',
      id: 'd-1',
      method: 'input',
      title: 'Which?',
      placeholder: JSON.stringify({
        orcaQuestionCard: 1,
        questions: [
          {
            question: 'Which?',
            multiSelect: true,
            options: [{ label: 'A', description: 'first' }, { label: 'B' }, { label: 'C' }]
          },
          { question: 'Name?' },
          { question: 'When?', options: [{ label: 'Now' }, { label: 'Later (Recommended)' }] }
        ]
      })
    })
    expect(JSON.stringify(h.transitions)).toContain('"description":"first"')
    const itemId = agentJournalItemKey(
      createLegacyProviderTimelineIdentityScheme({
        agent: 'pi',
        sessionId: 'pi-dialog-test'
      }).request({ generation: 'gen-1', key: 'd-1', incarnation: 1 })
    )
    await h.dialogs.respond(
      itemId,
      {
        kind: 'answers',
        answers: [
          { questionId: 'q1', optionIds: ['option-2', 'option-0'], other: 'mine' },
          { questionId: 'q2', optionIds: [], other: 'Robo' },
          { questionId: 'q3', optionIds: [], other: 'Later\n\nAttached file: "/a.txt"' }
        ],
        submitted: [
          { questionId: 'q1', optionIds: ['option-2', 'option-0'], other: 'mine' },
          { questionId: 'q2', optionIds: [], other: 'Robo' },
          { questionId: 'q3', optionIds: ['option-1'], attachments: ['/a.txt'] }
        ]
      },
      async () => {}
    )
    expect(h.sent).toEqual([
      {
        type: 'extension_ui_response',
        id: 'd-1',
        value: JSON.stringify({
          answers: [
            { selected: [0, 2], other: 'mine' },
            { selected: [], other: 'Robo' },
            { selected: [1], other: 'Attached file: "/a.txt"' }
          ]
        })
      }
    ])
  })
})
