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
