import { describe, expect, it } from 'vitest'
import { itemMailClosedChat } from './bot-item-mail-closed-chat'

describe('itemMailClosedChat', () => {
  it('names the chat Orca closed when its mail landed in another chat', () => {
    expect(
      itemMailClosedChat({
        landedRoot: 'home-chat',
        owedChatId: 'side-chat',
        autoClosedAt: 5,
        title: 'Share dialog fix'
      })
    ).toEqual({ chatId: 'side-chat', title: 'Share dialog fix' })
  })

  it('names nothing when the mail reached the chat itself, through any session of its lineage', () => {
    expect(
      itemMailClosedChat({
        landedRoot: 'side-chat',
        owedChatId: 'side-chat',
        autoClosedAt: 5,
        title: 'Share dialog fix'
      })
    ).toBeUndefined()
  })

  it('names nothing for a chat closed by hand', () => {
    expect(
      itemMailClosedChat({
        landedRoot: 'home-chat',
        owedChatId: 'side-chat',
        autoClosedAt: null,
        title: 'Share dialog fix'
      })
    ).toBeUndefined()
  })
})
