import { expect, it } from 'vitest'
import { createCodexDispatchEchoes } from './codex-structured-dispatch-echo'
import { settleCodexSendsInEndedTurn } from './codex-structured-turn-end-settlement'

it('requests a fresh launch only after the primary thread fails with a catalog refusal', () => {
  const session = {
    threadId: 'primary',
    dispatchEchoes: createCodexDispatchEchoes(),
    catalogRefused: false
  }
  const message = JSON.stringify({
    type: 'error',
    status: 400,
    error: { code: 'model_not_found', subreason: 'model_not_in_accessible_catalog' }
  })
  const complete = (threadId: string, text: string, codexErrorInfo = 'other') => {
    settleCodexSendsInEndedTurn(session, {
      sessionId: 'chat',
      method: 'turn/completed',
      params: {
        threadId,
        turn: { id: 'turn', status: 'failed', error: { message: text, codexErrorInfo } }
      }
    })
    return session.catalogRefused
  }
  expect(complete('child', message)).toBe(false)
  expect(complete('primary', message, 'unauthorized')).toBe(false)
  expect(complete('primary', 'model_not_found')).toBe(false)
  expect(complete('primary', message.replace('model_not_in_accessible_catalog', 'unknown'))).toBe(
    false
  )
  expect(complete('primary', message)).toBe(true)
  expect(complete('primary', 'unrelated failure')).toBe(false)
})
