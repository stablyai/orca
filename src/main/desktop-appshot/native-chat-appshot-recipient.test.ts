import { describe, expect, it } from 'vitest'
import { NativeChatAppshotRecipient, type AppshotWindow } from './native-chat-appshot-recipient'

const chat = { webContentsId: 1, crashed: false }
const terminal = { webContentsId: 2, crashed: false }

function setup() {
  const open: AppshotWindow[] = [chat, terminal]
  const recipient = new NativeChatAppshotRecipient(
    () => open,
    () => terminal
  )
  return { open, recipient }
}

describe('NativeChatAppshotRecipient', () => {
  it('keeps the window of the last used chat when another window was focused later', () => {
    const { recipient } = setup()
    expect(recipient.current()).toBe(terminal)
    recipient.chatUsed(1)
    expect(recipient.current()).toBe(chat)
  })

  it('has no recipient once that window closed, instead of another window', () => {
    const { open, recipient } = setup()
    recipient.chatUsed(1)
    open.shift()
    expect(recipient.current()).toBeNull()
  })

  it('ignores reports from windows that are not full app windows', () => {
    const { recipient } = setup()
    recipient.chatUsed(99)
    expect(recipient.current()).toBe(terminal)
  })
})
