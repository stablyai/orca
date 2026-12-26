import { expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

it('keeps thread spend separate from context, replay and incomplete turn counts', () => {
  const settled: AgentJournalItemBody[] = []
  const translator = createCodexJournalTranslator({
    sessionId: 's',
    primaryThreadId: () => 't',
    sink: {
      appendItem: (_, body) => {
        if (body.kind === 'turn' && body.state === 'completed') {
          settled.push(body)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
  })
  const send = (method: string, params: Record<string, unknown>, threadId = 't') =>
    translator.handle({ type: 'notification', sessionId: 's', threadId, method, params })
  const start = (id: string) => send('turn/started', { turn: { id } })
  const finish = (id: string) => send('turn/completed', { turn: { id, status: 'completed' } })
  const usage = (turnId: string, last: number, total: number, threadId = 't') =>
    send(
      'thread/tokenUsage/updated',
      {
        turnId,
        tokenUsage: {
          last: { totalTokens: last },
          total: { totalTokens: total },
          modelContextWindow: 1000
        }
      },
      threadId
    )
  start('a')
  usage('a', 95, 95)
  usage('a', 42, 137)
  usage('a', 42, 137)
  usage('a', 8, 137)
  usage('a', 100, 237, 'child')
  finish('a')
  send('turn/started', { turn: { id: 'worker' } }, 'child')
  usage('worker', 300, 300, 'child')
  send('turn/completed', { turn: { id: 'worker', status: 'completed' } }, 'child')
  start('b')
  usage('a', 42, 137)
  usage('b', 35, 172)
  finish('b')
  start('c')
  usage('c', 8, 8)
  finish('c')
  start('d')
  finish('d')
  start('e')
  usage('e', 7, 15)
  finish('e')
  start('f')
  usage('f', 85, 100)
  start('g')
  usage('g', 20, 120)
  finish('g')
  usage('f', 30, 150)
  finish('f')
  start('h')
  usage('h', 30, 180)
  finish('h')
  start('i')
  usage('i', 10, 190)
  start('j')
  usage('j', 20, 210)
  finish('i')
  finish('j')
  expect(settled.map((body) => (body.kind === 'turn' ? body.tokenUsage : undefined))).toEqual([
    { turn: 137, session: 137 },
    { turn: 35, session: 172 },
    { session: 8 },
    undefined,
    { session: 15 },
    { session: 120 },
    { session: 150 },
    { turn: 30, session: 180 },
    { session: 190 },
    { session: 210 }
  ])
  translator.dispose()
})
