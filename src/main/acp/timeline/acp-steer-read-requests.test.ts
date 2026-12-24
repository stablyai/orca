import { describe, expect, it } from 'vitest'
import { AcpTimelineTranslator } from './acp-timeline-translator'
import type { AcpSteerReadRequest } from '../turns/acp-steer-read-point'

const ALLOW = [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }]

/** A lane whose `child-call` belongs to a child agent, recording what the read point is told. */
function lane() {
  const translator = new AcpTimelineTranslator({
    sessionId: 's',
    dialect: {
      toolCallAgentId: (_session, callId) => (callId === 'child-call' ? 'agent-1' : undefined)
    }
  })
  const reads: AcpSteerReadRequest[] = []
  translator.beforeRequest = (read) => reads.push(read)
  let id = 0
  const permission = (toolCallId: string, extra: Record<string, unknown> = {}) =>
    translator.request(
      'session/request_permission',
      { sessionId: 's', toolCall: { toolCallId, title: 'Run ls' }, options: ALLOW, ...extra },
      ++id
    )
  const form = () =>
    translator.request(
      'elicitation/create',
      {
        sessionId: 's',
        mode: 'form',
        message: 'Pick one',
        requestedSchema: {
          type: 'object',
          properties: {
            color: {
              type: 'string',
              title: 'Color',
              oneOf: [
                { const: 'blue', title: 'Blue' },
                { const: 'green', title: 'Green' }
              ]
            }
          },
          required: ['color']
        }
      },
      ++id
    )
  return { translator, reads, permission, form }
}

describe('what the read point is told about', () => {
  it('a permission card for a call of this agent, and a form question', () => {
    const { reads, permission, form } = lane()
    permission('call-1')
    form()
    expect(reads).toEqual([{ kind: 'permission', toolCallId: 'call-1' }, { kind: 'question' }])
  })

  it('not a card for a child agent’s call', () => {
    const { reads, permission } = lane()
    permission('child-call')
    expect(reads).toEqual([])
  })

  it('not a card marked as replayed', () => {
    const { reads, permission } = lane()
    permission('call-1', { _meta: { isReplay: true } })
    expect(reads).toEqual([])
  })

  it('not an update shown while history loads', () => {
    const { translator } = lane()
    const updates: unknown[] = []
    translator.beforeUpdate = (update) => updates.push(update)
    const chunk = {
      sessionId: 's',
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Old' } }
    }
    translator.beginLoad()
    translator.notification('session/update', chunk, 1)
    translator.finishLoad()
    expect(updates).toEqual([])
    translator.notification('session/update', chunk, 2)
    expect(updates).toHaveLength(1)
  })

  it('not a card shown while history loads', () => {
    const { translator, reads, permission, form } = lane()
    translator.beginLoad()
    permission('call-1')
    form()
    expect(reads).toEqual([])
  })
})
