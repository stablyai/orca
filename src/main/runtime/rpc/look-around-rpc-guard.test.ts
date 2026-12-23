import { describe, expect, it } from 'vitest'
import { LOOK_AROUND_REFUSAL, REPLY_ONLY_REFUSAL } from '../../bots/bot-look-around-policy'
import { chatPaneKey } from '../../../shared/agent-session/view/chat-pane-address'
import { assertLookAroundMayCall } from './look-around-rpc-guard'

const HOME_CHAT = '11111111-1111-4111-8111-111111111111'
const LOOK_SESSION = '22222222-2222-4222-8222-222222222222'
const TIDY_SESSION = '33333333-3333-4333-8333-333333333333'

const runtime = {
  lookAround: {
    botOfLook: (sessionId: string) => (sessionId === LOOK_SESSION ? 'bot-1' : null),
    botOfTidyUp: (sessionId: string) => (sessionId === TIDY_SESSION ? 'bot-1' : null)
  }
}

describe('assertLookAroundMayCall', () => {
  it('refuses connector write methods for a look-around caller even when params spoof another chat', () => {
    for (const [method, params] of [
      [
        'connector.postOwner',
        { botId: 'bot-1', callerSessionId: HOME_CHAT, postId: 'p1', text: 'hi' }
      ],
      ['connector.postOwner', { botId: 'bot-1', postId: 'p1', text: 'hi' }],
      ['connector.reply', { sessionId: HOME_CHAT, replyId: 'r1', text: 'hi' }],
      ['connector.reply', { paneKey: chatPaneKey(HOME_CHAT), replyId: 'r1', text: 'hi' }],
      ['connector.react', { sessionId: HOME_CHAT, emoji: 'thumbsup' }],
      ['connector.leaveThread', { sessionId: HOME_CHAT }]
    ] as const) {
      expect(() =>
        assertLookAroundMayCall(
          runtime,
          { method, orchestrationCompatibilityEvidence: { agentSessionId: LOOK_SESSION } },
          undefined,
          params
        )
      ).toThrow(LOOK_AROUND_REFUSAL)
    }
  })

  it('refuses connector write methods when declared session params name a look-around run', () => {
    expect(() =>
      assertLookAroundMayCall(runtime, { method: 'connector.postOwner' }, undefined, {
        callerSessionId: LOOK_SESSION,
        postId: 'p1',
        text: 'hi'
      })
    ).toThrow(LOOK_AROUND_REFUSAL)
    expect(() =>
      assertLookAroundMayCall(runtime, { method: 'connector.reply' }, undefined, {
        paneKey: chatPaneKey(LOOK_SESSION),
        replyId: 'r1',
        text: 'hi'
      })
    ).toThrow(LOOK_AROUND_REFUSAL)
  })

  it('allows connector.act to reach its verb policy and allows normal sessions on connector writes', () => {
    expect(() =>
      assertLookAroundMayCall(
        runtime,
        {
          method: 'connector.act',
          orchestrationCompatibilityEvidence: { agentSessionId: LOOK_SESSION }
        },
        undefined,
        { sessionId: LOOK_SESSION, verb: 'read', args: {} }
      )
    ).not.toThrow()

    expect(() =>
      assertLookAroundMayCall(
        runtime,
        {
          method: 'connector.postOwner',
          orchestrationCompatibilityEvidence: { agentSessionId: HOME_CHAT }
        },
        undefined,
        { callerSessionId: HOME_CHAT, postId: 'p1', text: 'hi' }
      )
    ).not.toThrow()
  })

  it('refuses tidy-up callers on connector methods without blocking owner UI calls targeting a tidy-up session', () => {
    expect(() =>
      assertLookAroundMayCall(
        runtime,
        {
          method: 'connector.postOwner',
          orchestrationCompatibilityEvidence: { agentSessionId: TIDY_SESSION }
        },
        undefined,
        { botId: 'bot-1', callerSessionId: HOME_CHAT, postId: 'p1', text: 'hi' }
      )
    ).toThrow(REPLY_ONLY_REFUSAL)

    expect(() =>
      assertLookAroundMayCall(runtime, { method: 'connector.reply' }, undefined, {
        sessionId: TIDY_SESSION,
        replyId: 'r1',
        text: 'hi'
      })
    ).toThrow(REPLY_ONLY_REFUSAL)

    // Non-connector RPCs with params.sessionId can target a background session from the owner's UI.
    expect(() =>
      assertLookAroundMayCall(runtime, { method: 'agent.stop' }, undefined, {
        sessionId: TIDY_SESSION
      })
    ).not.toThrow()
  })
})
