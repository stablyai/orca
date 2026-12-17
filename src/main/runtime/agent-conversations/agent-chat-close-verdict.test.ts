import { describe, expect, it } from 'vitest'
import { chatCloseVerdict, type ChatCloseFacts } from './agent-chat-close-verdict'

const idle: ChatCloseFacts = {
  kind: 'chat',
  open: true,
  states: ['done'],
  isCaller: false,
  force: false
}

describe('chatCloseVerdict', () => {
  it('closes an open idle chat', () => {
    expect(chatCloseVerdict(idle)).toEqual({ status: 'close' })
  })

  it.each(['working', 'blocked', 'waiting'] as const)('skips a %s chat unless forced', (state) => {
    expect(chatCloseVerdict({ ...idle, states: [state] })).toEqual({
      status: 'skipped',
      reason: state
    })
    expect(chatCloseVerdict({ ...idle, states: [state], force: true })).toEqual({ status: 'close' })
  })

  it('refuses the caller’s own chat unless forced', () => {
    expect(chatCloseVerdict({ ...idle, isCaller: true })).toEqual({
      status: 'refused',
      reason: 'own_chat'
    })
    expect(chatCloseVerdict({ ...idle, isCaller: true, force: true })).toEqual({ status: 'close' })
  })

  it('never lets force close a terminal agent or a chat that is not open', () => {
    expect(chatCloseVerdict({ ...idle, kind: 'terminal', force: true })).toEqual({
      status: 'refused',
      reason: 'not_a_chat'
    })
    expect(chatCloseVerdict({ ...idle, open: false, states: [], force: true })).toEqual({
      status: 'skipped',
      reason: 'not_open'
    })
  })
})
