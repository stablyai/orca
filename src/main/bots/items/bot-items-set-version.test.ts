import { expect, it } from 'vitest'
import { BotItemsStore } from './bot-items-store'

it('keeps an owner answer, item history, and outgoing mail intact when an older chat update arrives', () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const itemChat = { kind: 'bot', botId: 'designer', chatId: 'item-chat' } as const
    const otherChat = { ...itemChat, chatId: 'other-chat' }
    const { uid } = store.add(
      {
        ownerBotId: itemChat.botId,
        chatId: itemChat.chatId,
        source: { kind: 'chat', title: 'Design' },
        title: 'Revise the design',
        status: 'working',
        links: []
      },
      itemChat
    )
    const ask = { status: 'needs_you', comment: 'Which of the original designs?' } as const
    store.set(uid, ask, itemChat)
    const observed = store.showRows(uid, 0, 100)
    const observedVersion = observed.rows.items[0]!.version
    store.ownerComment(uid, 'Redo the design.', { kind: 'owner' })
    const current = store.showRows(uid, 0, 100)
    const item = current.rows.items[0]!
    const mail = store.owedMail(0)
    expect(item).toMatchObject({ status: 'working', questionEvent: null })

    expect(() => store.set(uid, { ...ask, expectedVersion: observedVersion }, otherChat)).toThrow(
      expect.objectContaining({ code: 'item_changed' })
    )
    expect(store.showRows(uid, 0, 100)).toEqual(current)
    expect(store.owedMail(0)).toEqual(mail)

    store.set(
      uid,
      { expectedVersion: item.version, status: 'needs_you', comment: 'Review the new design?' },
      otherChat
    )
    expect(store.get(uid)).toMatchObject({ status: 'needs_you' })
    expect(store.owedMail(mail.through ?? 0).mails).toMatchObject([
      {
        chatId: 'item-chat',
        changes: [{ event: { data: { text: 'Review the new design?' } } }, {}]
      }
    ])

    store.set(uid, { status: 'working', comment: 'Continuing the revision.' }, otherChat)
    expect(store.get(uid)).toMatchObject({ status: 'working', questionEvent: null })
  } finally {
    store.dispose()
  }
})

it('says a write moved the item to Needs you, by its status in the write itself', () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const chat = { kind: 'bot', botId: 'designer', chatId: 'item-chat' } as const
    const { uid } = store.add(
      {
        ownerBotId: chat.botId,
        chatId: chat.chatId,
        source: { kind: 'chat', title: 'Design' },
        title: 'Revise the design',
        status: 'working',
        links: []
      },
      chat
    )
    const ask = (comment: string) => store.set(uid, { status: 'needs_you', comment }, chat)
    expect(ask('Which design?').asked).toBe(true)
    expect(ask('Or which color?').asked).toBeUndefined()
    // The owner's answer moves it on before the next ask lands.
    store.ownerComment(uid, 'Blue.', { kind: 'owner' })
    expect(ask('Which blue?').asked).toBe(true)
  } finally {
    store.dispose()
  }
})

it('keeps the version of a field edit and comment when another chat edits before the reply', () => {
  const store = BotItemsStore.open(':memory:')
  try {
    const chat = { kind: 'bot', botId: 'designer', chatId: 'item-chat' } as const
    const { uid } = store.add(
      {
        ownerBotId: chat.botId,
        chatId: chat.chatId,
        source: { kind: 'chat', title: 'Design' },
        title: 'Draft layout',
        status: 'working',
        links: []
      },
      chat
    )
    const first = store.set(
      uid,
      { expectedVersion: 1, title: 'New layout', comment: 'Use wider margins.' },
      chat
    )
    store.set(uid, { description: 'Keep the sidebar.' }, { ...chat, chatId: 'other-chat' })
    expect(first.receipt).toEqual({ version: 3, lastEventId: 'e3' })
    expect(() =>
      store.set(uid, { expectedVersion: first.receipt.version, description: 'Remove it.' }, chat)
    ).toThrow(expect.objectContaining({ code: 'item_changed' }))
    expect(store.get(uid)?.description).toBe('Keep the sidebar.')
  } finally {
    store.dispose()
  }
})
