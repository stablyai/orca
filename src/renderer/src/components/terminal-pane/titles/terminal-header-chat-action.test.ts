import { describe, expect, it } from 'vitest'
import { terminalHeaderChatAction } from './terminal-header-chat-action'

const idle = {
  isActivePane: true,
  canShowTerminal: false,
  canContinueInChat: false,
  canResumeInNewChat: false
}

describe('terminalHeaderChatAction', () => {
  it('hides every chat control on a pane that is not active', () => {
    expect(
      terminalHeaderChatAction({
        ...idle,
        isActivePane: false,
        canShowTerminal: true,
        canContinueInChat: true,
        canResumeInNewChat: true
      })
    ).toBeNull()
  })

  it('offers the terminal when this pane is already showing chat', () => {
    expect(
      terminalHeaderChatAction({
        ...idle,
        canShowTerminal: true,
        canContinueInChat: true,
        canResumeInNewChat: true
      })
    ).toBe('show-terminal')
  })

  it('offers continue-in-chat before opening a new chat', () => {
    expect(
      terminalHeaderChatAction({
        ...idle,
        canContinueInChat: true,
        canResumeInNewChat: true
      })
    ).toBe('continue-in-chat')
  })

  it('falls back to a new chat when this terminal cannot switch in place', () => {
    expect(terminalHeaderChatAction({ ...idle, canResumeInNewChat: true })).toBe(
      'resume-in-new-chat'
    )
  })

  it('shows nothing when this terminal has no chat route', () => {
    expect(terminalHeaderChatAction(idle)).toBeNull()
  })
})
