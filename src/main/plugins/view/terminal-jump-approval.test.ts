import { expect, it } from 'vitest'
import { authorizeTerminalJump, beginTerminalJump } from './terminal-jump-approval'

it('only the latest approved jump may select once and request focus in its own window', () => {
  const controller = new AbortController()
  const scope = { signal: controller.signal, assertActive() {} }
  const first = beginTerminalJump(1, scope, 10000)
  const next = beginTerminalJump(2, scope, 10000)
  try {
    expect(authorizeTerminalJump(1, first.requestId, 'select')).toBe(false)
    expect(authorizeTerminalJump(1, next.requestId, 'select')).toBe(false)
    expect(authorizeTerminalJump(2, next.requestId, 'focus')).toBe(false)
    expect(authorizeTerminalJump(2, next.requestId, 'select')).toBe(true)
    expect(authorizeTerminalJump(2, next.requestId, 'select')).toBe(false)
    controller.abort()
    expect(authorizeTerminalJump(2, next.requestId, 'focus')).toBe(false)
    expect(next.active()).toBe(false)
  } finally {
    next.cancel()
  }
})
