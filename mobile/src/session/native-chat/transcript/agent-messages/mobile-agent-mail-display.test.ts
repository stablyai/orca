import { describe, expect, it } from 'vitest'
import type { AgentMessageSource } from '../../../../../../src/shared/agent-session/journal/agent-session-message-source'
import { foldedMailCard } from '../../../../../../src/shared/agent-session/view/messages/folded-mail-card'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'

describe('mobile agent mail display and copy text', () => {
  it('hides truncated internal payloads, mail notes, and banners on multi-block and missing-offset mail', () => {
    const payload = '{"taskId":"task_1","dispatchId":"disp_1","outcome":"succeeded"}'
    const bodyWithJson = 'Summary:\n\n```json\n{"userField":42}\n```'
    const text = [
      '──── From: TERM_ALPHA (term_alpha) (worker_done) ────',
      'Subject: Checks finished',
      bodyWithJson,
      `[Payload: ${payload}]`,
      "[Reply: orca orchestration reply --id msg_1 --body '...']",
      '─'.repeat(60),
      '',
      '[Agent mail. Report progress only if needed.]',
      '[Orca: your final message stays in Orca.]'
    ].join('\n')

    const multiBlockSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [{ messageId: 'msg_1', runId: 'run_1', from: 'term_alpha' }]
      }
    }
    const multiBlockMessage: NativeChatMessage = {
      id: 'm-1',
      role: 'user',
      source: 'transcript',
      timestamp: 1,
      from: multiBlockSource,
      blocks: [
        { type: 'text', text },
        { type: 'image-ref', path: '/store/shot.png' }
      ]
    }
    expect(mobileNativeChatDisplayCopyText(multiBlockMessage)).toBe(
      `Checks finished\n\n${bodyWithJson}`
    )

    const cutText = `${text.slice(0, text.indexOf(payload) + 18)}…`
    const cutSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [
          {
            messageId: 'msg_1',
            runId: 'run_1',
            from: 'term_alpha',
            content: {
              subject: [text.indexOf('Checks finished'), text.indexOf('Checks finished') + 15],
              body: [text.indexOf(bodyWithJson), text.indexOf(bodyWithJson) + bodyWithJson.length],
              payload: [text.indexOf(payload), text.indexOf(payload) + payload.length]
            }
          }
        ]
      }
    }
    expect(
      mobileNativeChatDisplayCopyText({
        ...multiBlockMessage,
        shortened: true,
        from: cutSource,
        blocks: [{ type: 'text', text: cutText }]
      })
    ).toBe(`Checks finished\n\n${bodyWithJson}\n\n…`)

    const foldedSource: AgentMessageSource = {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:11111111-1111-4111-8111-111111111111',
        dispatchId: null,
        messages: [
          { messageId: 'msg_1', runId: 'run_1', from: 'term_alpha' },
          { messageId: 'msg_2', runId: 'run_1', from: 'term_alpha' }
        ]
      }
    }
    const foldedText = `[Orca: 2 messages, oldest first.]\n\n${text}\n\n${text.replace('msg_1', 'msg_2')}`
    const foldedMessage: NativeChatMessage = {
      id: 'm-folded',
      role: 'user',
      source: 'transcript',
      timestamp: 2,
      from: foldedSource,
      blocks: [{ type: 'text', text: foldedText }]
    }
    expect(foldedMailCard(foldedMessage.blocks, foldedSource)?.hasSubjects).toBe(false)
    expect(mobileNativeChatDisplayCopyText(foldedMessage)).toBe(
      `Checks finished\n\n${bodyWithJson}\n\n---\n\nChecks finished\n\n${bodyWithJson}`
    )
  })
})
