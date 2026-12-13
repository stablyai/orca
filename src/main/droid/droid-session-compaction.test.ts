import { describe, expect, it } from 'vitest'
import { DROID_ACP_DIALECT } from '../acp/acp-dialects/droid-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { AcpHostCommandError } from '../acp/transport/acp-errors'
import { DroidCompactionExchange } from './droid-session-compaction'

const response = (id: string, body: object): string =>
  JSON.stringify({ jsonrpc: '2.0', type: 'response', id, ...body })

describe('DroidCompactionExchange', () => {
  it('asks Droid to compact only after the session load has answered', () => {
    const exchange = new DroidCompactionExchange('session-1')
    expect(JSON.parse(exchange.open())).toMatchObject({
      method: 'droid.load_session',
      params: { sessionId: 'session-1' }
    })
    expect(exchange.read('{"type":"notification","method":"droid.session_notification"}')).toBe(
      undefined
    )
    const loaded = exchange.read(response('load', { result: { session: {} } }))
    expect(loaded && 'write' in loaded && JSON.parse(loaded.write)).toMatchObject({
      id: 'compact',
      method: 'droid.compact_session'
    })
    expect(
      exchange.read(
        response('compact', { result: { newSessionId: 'session-1', removedCount: 10 } })
      )
    ).toEqual({ done: { removedCount: 10 } })
  })

  it('does not compact when the load fails or the session moves', () => {
    const exchange = new DroidCompactionExchange('session-1')
    expect(exchange.read(response('load', { error: { code: -32603, message: 'gone' } }))).toEqual({
      failed: 'Droid could not open this chat to compact it: gone'
    })
    expect(
      exchange.read(response('compact', { result: { newSessionId: 'session-2', removedCount: 1 } }))
    ).toEqual({ failed: 'Droid moved the compacted chat to another session' })
  })
})

it("shows why Droid's compaction helper failed", () => {
  const lane = new AcpTimelineTranslator({ sessionId: 'session-1', dialect: DROID_ACP_DIALECT })
  lane.openPrompt('compact-1', 1, 'compact:1')
  const failed = new Error('Droid compaction helper did not exit')
  expect(lane.promptFailed('compact-1', new AcpHostCommandError(failed), 2)[0]).toMatchObject({
    type: 'item.close',
    body: { kind: 'status', tone: 'error', text: expect.stringContaining('did not exit') }
  })
})
