import { describe, expect, it } from 'vitest'
import { openStoredHarness } from './claude-turn-ownership.test-fixture'
import { keptClaudeTurn } from '../../relay/claude-kept-turn'
import { createClaudeJournalTranslator } from './claude-structured-journal-translation'
import { readJournalDomainTurnAttribution } from '../../../native-chat/agent-session-journal/journal-domain-turn-attribution'
import {
  chatIdentity,
  dispatch,
  echo,
  reply,
  root,
  SESSION,
  stop
} from './claude-steer-handoff.test-fixture'

describe('Claude turn owner across late output and Stop', () => {
  it('uses an exact first output input before either started or echo without settling delivery', async () => {
    const h = openStoredHarness()
    h.admit('group-post-1')
    try {
      await h.startSession()
      const a = await dispatch(h, 1)
      reply(h, 11_000, a)
      h.emit(11_001, { type: 'result', subtype: 'success', uuid: 'result' })
      expect(h.turn('assistant-a')?.body).toMatchObject({
        userItemId: 'orca:group-post-1',
        outcome: 'success'
      })
      expect(h.lateSettlements).toEqual([])
    } finally {
      await h.close()
    }
  })

  it('does not give unlabelled work to a folded send named by later output', async () => {
    const h = openStoredHarness()
    h.admit('group-post-1')
    try {
      await h.startSession()
      await dispatch(h, 1)
      h.admit('group-post-2')
      const b = await dispatch(h, 2)
      reply(h, 11_000)
      echo(h, 11_001, b)
      h.emit(11_002, {
        type: 'assistant',
        uuid: 'assistant-b',
        user_message_uuid: b,
        message: { id: 'msg_fold', role: 'assistant', content: [{ type: 'text', text: 'Folded' }] }
      })
      h.emit(11_003, { type: 'result', subtype: 'success', uuid: 'result' })
      expect(h.turn('assistant-a')?.body).toMatchObject({
        userItemId:
          'legacy:claude:00000000-0000-4000-8000-00000000c1a1:turn-lifecycle%3Aassistant-a',
        outcome: 'success'
      })
      expect(h.lateSettlements).toEqual([
        {
          sessionId: chatIdentity.sessionId,
          clientMessageId: 'group-post-2',
          providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: b }
        }
      ])
    } finally {
      await h.close()
    }
  })

  it('keeps the recorded output opener in a list-only result regardless of list order', async () => {
    const h = openStoredHarness()
    h.admit('group-post-1')
    try {
      await h.startSession()
      const a = await dispatch(h, 1)
      h.admit('group-post-2')
      const b = await dispatch(h, 2)
      h.emit(10_999, {
        type: 'stream_event',
        uuid: 'stream-1',
        event: { type: 'message_start', message: { id: 'msg_a', role: 'assistant', content: [] } }
      })
      reply(h, 11_000, a)
      h.emit(11_001, {
        type: 'result',
        subtype: 'success',
        uuid: 'result',
        user_message_uuids: [b, a]
      })
      expect(h.turn('stream-1')?.body).toMatchObject({ userItemId: 'orca:group-post-1' })
      expect(h.submission('group-post-1')).toMatchObject({ answeredInTurn: { via: 'start' } })
      expect(h.submission('group-post-2')).toMatchObject({ answeredInTurn: { via: 'steer' } })
      expect(h.lateSettlements).toMatchObject([
        {
          clientMessageId: 'group-post-2',
          providerIdentity: { uuid: b },
          answeredInTurn: { via: 'steer' }
        },
        {
          clientMessageId: 'group-post-1',
          providerIdentity: { uuid: a },
          answeredInTurn: { via: 'start' }
        }
      ])
    } finally {
      await h.close()
    }
  })

  it('preserves a confirmed ordinary opener when a singleton Stop precedes its echo', async () => {
    const h = openStoredHarness()
    h.admit('group-post-1')
    try {
      await h.startSession()
      const a = await dispatch(h, 1)
      h.emit(10_999, { type: 'command_lifecycle', command_uuid: a, state: 'started' })
      reply(h, 11_000, a)
      await stop(h, 11_001, a)
      expect(h.lateSettlements).toMatchObject([
        {
          clientMessageId: 'group-post-1',
          providerIdentity: { uuid: a },
          answeredInTurn: { via: 'start' }
        }
      ])
      expect(h.submission('group-post-1')).toMatchObject({
        dispatchState: 'accepted',
        answeredInTurn: { via: 'start' }
      })
      expect(h.turn('assistant-a')?.body).toMatchObject({
        userItemId: 'orca:group-post-1',
        outcome: 'cancellation'
      })
    } finally {
      await h.close()
    }
  })

  it('keeps a started but unechoed Stop target in doubt until its late echo', async () => {
    const h = openStoredHarness()
    h.admit('group-post-1')
    try {
      await h.startSession()
      const a = await dispatch(h, 1)
      h.emit(10_999, { type: 'command_lifecycle', command_uuid: a, state: 'started' })
      await stop(h, 11_000, a)
      expect(h.lateSettlements).toEqual([
        {
          sessionId: chatIdentity.sessionId,
          clientMessageId: 'group-post-1',
          state: 'unknown',
          reason: 'provider_ended_before_acknowledgement'
        }
      ])
      expect(h.submission('group-post-1')).toMatchObject({ dispatchState: 'unknown' })
      h.emit(11_001, { type: 'command_lifecycle', command_uuid: a, state: 'cancelled' })
      echo(h, 11_002, a)
      expect(h.lateSettlements[1]).toEqual({
        sessionId: chatIdentity.sessionId,
        clientMessageId: 'group-post-1',
        providerIdentity: { provider: 'claude', sessionId: SESSION, uuid: a }
      })
      expect(h.submission('group-post-1')).toMatchObject({ dispatchState: 'accepted' })
    } finally {
      await h.close()
    }
  })
})

describe('Claude turn ownership through a kept session', () => {
  it.each(['before', 'after'] as const)(
    'indexes the only started send with a queued contender and started %s its echo, through resume',
    async (order) => {
      const h = openStoredHarness()
      h.admit('group-post-1')
      try {
        await h.startSession()
        const uuid = await dispatch(h, 1)
        const queued = await dispatch(h, 2)
        const started = (at: number) =>
          h.emit(at, { type: 'command_lifecycle', command_uuid: uuid, state: 'started' })
        if (order === 'before') {
          started(10_998)
        }
        h.emit(10_999, { type: 'command_lifecycle', command_uuid: queued, state: 'queued' })
        if (order === 'after') {
          echo(h, 10_999, uuid)
          expect(h.lateSettlements).toEqual([])
          h.emit(10_999, { type: 'command_lifecycle', command_uuid: uuid, state: 'cancelled' })
          started(10_999)
        }
        h.emit(11_000, {
          type: 'stream_event',
          uuid: 'stream-1',
          event: {
            type: 'message_start',
            message: { id: 'msg_1', role: 'assistant', content: [] }
          }
        })
        expect(h.turn('stream-1')?.body).toMatchObject({
          state: 'running',
          userItemId: 'orca:group-post-1'
        })
        if (order === 'before') {
          echo(h, 11_001, uuid)
        }
        expect(h.submission('group-post-1')).toMatchObject({
          dispatchState: 'accepted',
          answeredInTurn: { via: 'start' }
        })
        const running = h.turn('stream-1')
        if (!running) {
          throw new Error('missing saved turn')
        }
        const kept = keptClaudeTurn([running], SESSION)
        if (kept?.kind !== 'turn') {
          throw new Error('expected a kept running turn')
        }
        const resumed = createClaudeJournalTranslator({ sink: h.sink })
        try {
          resumed.adoptKept({
            turn: kept.turn,
            tools: [],
            backgroundTasks: [],
            subagentLaunches: new Map()
          })
          resumed.handle({
            type: 'message',
            sessionId: chatIdentity.sessionId,
            observedAt: 11_002,
            message: {
              ...root,
              type: 'result',
              subtype: 'success',
              uuid: 'resumed-result',
              user_message_uuid: uuid
            }
          })
          const ended = h.turn('stream-1')
          expect(ended?.body).toMatchObject({ state: 'completed', outcome: 'success' })
          const attribution = readJournalDomainTurnAttribution(h.scope, 'stream-1', ended!.sequence)
          expect(attribution.opener?.itemId).toBe('orca:group-post-1')
          expect(attribution.messages?.map((item) => item.itemId)).toEqual(['orca:group-post-1'])
        } finally {
          resumed.dispose()
        }
      } finally {
        await h.close()
      }
    }
  )
})
