import { expect, it } from 'vitest'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { TRAE_LAUNCH_SPEC } from './trae-acp-launch-spec'

it('keeps TRAE queue updates ephemeral, only for the current prompt until output starts', () => {
  const sessionId = 'test'
  const translator = new AcpTimelineTranslator({ sessionId, dialect: TRAE_LAUNCH_SPEC.dialect })
  const queue = (position: unknown, replay = false) =>
    translator.notification(
      'session/update',
      {
        sessionId,
        _meta: { isReplay: replay },
        update: {
          sessionUpdate: 'session_info_update',
          _meta: { trae: { queueStatus: { state: 'waiting', position } } }
        }
      },
      2
    )
  expect(queue(20)).toEqual([])
  translator.openPrompt('a', 1)
  expect(queue(20, true)).toEqual([])
  expect(queue(null)).toMatchObject([{ type: 'activity', text: 'Queued by Trae…' }])
  expect(queue(8)).toMatchObject([{ type: 'activity', text: 'Trae queue position: 8' }])
  expect(queue(8)).toEqual([])
  expect(queue(5)).toMatchObject([{ type: 'activity', text: 'Trae queue position: 5' }])
  const answer = translator.notification(
    'session/update',
    {
      sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK' } }
    },
    3
  )
  expect(answer).toContainEqual({ type: 'activity', text: null })
  expect(answer.some((event) => event.type === 'text.delta')).toBe(true)
  translator.promptResult('a', { stopReason: 'end_turn' }, 4)
  expect(queue(2)).toEqual([])
  translator.dispose()
})

it('keeps resumed TRAE replies separate when the new process restarts its message counter', () => {
  const sessionId = 'test'
  function reply(prompt: string) {
    const translator = new AcpTimelineTranslator({ sessionId, dialect: TRAE_LAUNCH_SPEC.dialect })
    translator.openPrompt(prompt, 1)
    const events = translator.notification(
      'session/update',
      {
        sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          messageId: 'msg_0',
          content: { type: 'text', text: 'OK' }
        }
      },
      2
    )
    translator.dispose()
    return events.find((event) => event.type === 'text.delta')?.item
  }
  const original = reply('a')
  expect(original).toBeDefined()
  expect(reply('a')).toEqual(original)
  expect(reply('b')).not.toEqual(original)
})
