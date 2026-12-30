import { describe, expect, it, vi } from 'vitest'
import { DEVIN_LAUNCH_SPEC } from '../../devin/devin-acp-launch-spec'
import { tick } from '../process/testing/acp-scripted-agent.test-support'
import { isAcpReadySession } from '../session/children/acp-structured-child'
import {
  acquireScriptedAcpRun,
  removeScriptedAcpRunFolders
} from '../session/testing/acp-scripted-run.test-fixture'
import { DEVIN_ACP_DIALECT } from './devin-dialect'

// Captured from Devin CLI 3000.14.30821's ask_user_question (one single- and one multi-select).
const askUserQuestion = {
  mode: 'form',
  sessionId: 'snowy-plain',
  requestedSchema: {
    type: 'object',
    properties: {
      q0: {
        type: 'string',
        title: 'Color',
        description: 'Which color?',
        oneOf: [
          { const: 'Red', title: 'Red' },
          { const: 'Blue', title: 'Blue' }
        ]
      },
      q1: {
        type: 'array',
        title: 'Fruits',
        description: 'Which fruits?',
        minItems: 1,
        items: {
          anyOf: [
            { const: 'Apple', title: 'Apple' },
            { const: 'Pear', title: 'Pear' }
          ]
        }
      }
    },
    required: ['q0', 'q1']
  },
  message: 'Which color?',
  _meta: { 'cognition.ai/allowOther': true, 'cognition.ai/toolCallId': 'call_ab6414fd766dac48' }
}

describe('Devin ask_user_question', () => {
  it('refuses forms that are not ask_user_question, such as /cloud-setup secrets', () => {
    const { _meta, ...unmarkedForm } = askUserQuestion
    const { 'cognition.ai/allowOther': _allowOther, ...noOtherMeta } = _meta
    const noOtherForm = { ...askUserQuestion, _meta: noOtherMeta }
    const cloudSetupForm = {
      ...askUserQuestion,
      _meta: { ..._meta, 'cognition.ai/cloudSetupSecretValues': {} }
    }
    for (const form of [unmarkedForm, noOtherForm, cloudSetupForm]) {
      expect(() => DEVIN_ACP_DIALECT.request?.('elicitation/create', form)).toThrow(
        expect.objectContaining({ code: -32602 })
      )
    }
  })
})

const emptyResponse = 'The model ended its turn without a response. Send a message to continue.'

it.each([
  { limit: undefined, replies: ['Do this once'], outcome: 'failure' },
  { limit: '1', replies: ['Do this once', 'continue'], outcome: 'success' },
  { limit: '2', replies: ['Do this once', 'continue', 'continue'], outcome: 'failure' }
])(
  'settles a thought-only Devin turn once with retry limit $limit',
  async ({ limit, replies, outcome }) => {
    vi.stubEnv('ORCA_DEVIN_EMPTY_RESPONSE_RETRIES', limit)
    try {
      const { session, agent, steps } = await acquireScriptedAcpRun({
        toolFree: false,
        spec: DEVIN_LAUNCH_SPEC
      })
      if (!isAcpReadySession(session)) {
        throw new Error('expected ready Devin session')
      }
      const requests: unknown[] = []
      agent.on('session/prompt', (frame) => {
        requests.push(frame.params)
        const answered = (limit === '1' && requests.length === 2) || requests.length > 3
        agent.notify('session/update', {
          sessionId: 'agent-1',
          update: {
            sessionUpdate: answered ? 'agent_message_chunk' : 'agent_thought_chunk',
            content: { type: 'text', text: answered ? 'Finished' : 'Thinking' }
          }
        })
        if (answered) {
          agent.reply(frame, { stopReason: 'end_turn' })
        } else {
          agent.fail(frame, -32021, emptyResponse)
        }
      })
      session.turns.dispatch(
        {
          clientMessageId: 'work',
          prompt: [{ type: 'text', text: 'Do this once' }],
          requestedAt: 1
        },
        'steer'
      )
      await tick()
      expect(requests).toMatchObject(
        replies.map((text) => ({ sessionId: 'agent-1', prompt: [{ type: 'text', text }] }))
      )
      expect(steps.filter((step) => step.kind === 'settlement')).toMatchObject([
        { resolution: { ending: { end: { state: 'completed', outcome } } } }
      ])
      expect(session.turns.running).toBe(false)
    } finally {
      vi.unstubAllEnvs()
      await removeScriptedAcpRunFolders()
    }
  }
)
