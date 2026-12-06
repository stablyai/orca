import { expect, it } from 'vitest'
import { DeepLinkState } from './deep-link-state'

it('holds a terminal link until the window pulls it, and hands it on as written', () => {
  const state = new DeepLinkState()
  const link = 'orca://terminal/term_abc'
  expect(state.accepts(link)).toBe(true)
  expect(state.accepts('orca://terminal/term_a%20b')).toBe(false)
  expect(state.capture(['orca', link])).toBe(true)
  expect(state.consumeTerminalLink()).toEqual({ handle: 'term_abc' })
  expect(state.consumeTerminalLink()).toBeNull()
  state.capture([link])
  expect(state.drainArguments()).toEqual([link])
  expect(state.consumeTerminalLink()).toBeNull()
})
