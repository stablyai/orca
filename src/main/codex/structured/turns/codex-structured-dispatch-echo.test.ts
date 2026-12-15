import { codexThreadActivity } from '../../app-server/codex-structured-thread-facts'
import { describe, expect, it } from 'vitest'
import { MAX_CODEX_PENDING_DISPATCH_ECHOES } from './codex-dispatch-receipt-correlation'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'

describe('createCodexDispatchEchoes', () => {
  it('evicts completed-turn un-echoed entries at capacity instead of refusing new sends', () => {
    const echoes = createCodexDispatchEchoes()
    for (let index = 0; index < MAX_CODEX_PENDING_DISPATCH_ECHOES; index += 1) {
      const clientMessageId = `msg-${index}`
      const turnId = `turn-${index}`
      expect(echoes.arm(clientMessageId, index)).toBe(true)
      echoes.bindTurn(clientMessageId, 'thread-1', turnId, 'start', index)
      echoes.endTurn('thread-1', turnId, { status: 'completed' })
    }
    expect(echoes.size).toBe(MAX_CODEX_PENDING_DISPATCH_ECHOES)
    expect(echoes.arm('msg-next', 999)).toBe(true)
    expect(echoes.size).toBe(MAX_CODEX_PENDING_DISPATCH_ECHOES)
  })
})

it.each(['before', 'after'])('settles a turn ending %s reply bookkeeping once', (order) => {
  const doubts: string[] = []
  const echoes = createCodexDispatchEchoes(undefined, undefined, (id) => doubts.push(id))
  echoes.arm('send')
  const at = echoes.tick()
  const end = () => echoes.endTurn('thread', 'turn', { status: 'completed' })
  if (order === 'before') {
    end()
  }
  echoes.bindTurn('send', 'thread', 'turn', 'start', at)
  if (order === 'after') {
    end()
  }
  expect(doubts).toEqual(['send'])
  end()
  expect(doubts).toEqual(['send'])
  expect(echoes.settle('send')).toBe(true)
})

it.each(['before', 'after'])(
  'settles explicit idle %s reply bookkeeping in wire order',
  (order) => {
    const doubts: string[] = []
    const echoes = createCodexDispatchEchoes(undefined, undefined, (id) => doubts.push(id))
    echoes.arm('send')
    echoes.observeStatus(false)
    const at = echoes.tick()
    if (order === 'before') {
      echoes.observeStatus(false)
    }
    echoes.answered('send', at)
    if (order === 'after') {
      expect(doubts).toEqual([])
      echoes.observeStatus(false)
    }
    expect(doubts).toEqual(['send'])
    echoes.observeStatus(false)
    expect(doubts).toEqual(['send'])
    expect(echoes.settle('send')).toBe(true)
  }
)

it('never takes missing or malformed status as proof of idle', () => {
  const doubts: string[] = []
  const echoes = createCodexDispatchEchoes(undefined, undefined, (id) => doubts.push(id))
  echoes.arm('send')
  echoes.answered('send', echoes.tick())
  for (const status of [undefined, null, 'idle', {}, { type: 'notLoaded' }]) {
    echoes.observeStatus(codexThreadActivity({ status }))
  }
  expect(doubts).toEqual([])
  echoes.observeStatus(codexThreadActivity({ status: { type: 'idle' } }))
  expect(doubts).toEqual(['send'])
})
