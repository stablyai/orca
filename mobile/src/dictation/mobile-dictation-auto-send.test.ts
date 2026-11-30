import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileDictationAutoSend } from './mobile-dictation-auto-send'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText,
  subscribeMobileNativeChatDrafts
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import { subscribeModalShown } from '../components/sheets/modal-shown-signal'
import {
  emitPageAppInactive,
  onPageAppInactive
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'

const readChatA = () => readMobileNativeChatDraftText('chat-a')

describe('MobileDictationAutoSend', () => {
  let autoSend: MobileDictationAutoSend
  let sent: string[]
  let stale: () => void

  beforeEach(() => {
    vi.useFakeTimers()
    autoSend = new MobileDictationAutoSend({
      drafts: subscribeMobileNativeChatDrafts,
      modalShown: subscribeModalShown,
      appLeaves: onPageAppInactive
    })
    sent = []
    stale = autoSend.register('chat-a', () => sent.push('chat-a'), readChatA)
    autoSend.sendsTo('session-1')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sends a dictated chat message once when its countdown ends', () => {
    autoSend.arm('chat-a', 2000)
    expect(autoSend.start({ partial: false })?.scope).toBe('chat-a')
    vi.advanceTimersByTime(2000)
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['chat-a'])
  })

  it("keeps a failed dictation's words so far as a draft", () => {
    autoSend.arm('chat-a', 2000)
    expect(autoSend.start({ partial: true })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('keeps the draft when the agent session behind the chat is replaced mid-countdown', () => {
    autoSend.arm('chat-a', 2000)
    autoSend.start({ partial: false })
    autoSend.sendsTo('session-2')
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it("keeps the countdown when a newer composer for the same chat replaces the old one's Send", () => {
    const replaced = autoSend.register('chat-a', () => sent.push('newer'), readChatA)
    autoSend.arm('chat-a', 2000)
    autoSend.start({ partial: false })
    stale()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['newer'])
    replaced()
  })

  it('never sends a draft whose composer has no Send of its own, like a queued-message edit', () => {
    autoSend.arm('queued-edit:1', 2000)
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })
  it("keeps the draft when something besides the field edits it mid-countdown, like a transcript's Reply", () => {
    const room = 'host\0bot-groups:group-1\0group-1'
    autoSend.register(
      room,
      () => sent.push(readMobileNativeChatDraftText(room)),
      () => readMobileNativeChatDraftText(room)
    )
    setMobileNativeChatDraftText(room, 'what was dictated')
    autoSend.arm(room, 2000)
    autoSend.start({ partial: false })
    // Reply puts the bot's mention in front, as the room does, outside the field's handlers.
    editMobileNativeChatDraft(room, (draft) => `@Ada ${draft}`)
    expect(autoSend.getSnapshot()).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('keeps the words a draft when the app left the foreground before they landed, until a tap shows the user is back', () => {
    autoSend.arm('chat-a', 2000)
    // Android's shade, pulled down while the dictation starts, sends the shell's only leave.
    emitPageAppInactive()
    expect(autoSend.start({ partial: false })).toBeNull()
    autoSend.arm('chat-a', 2000)
    // The first microphone prompt leaves too; tapping Stop afterwards shows the user is back.
    emitPageAppInactive()
    autoSend.present()
    expect(autoSend.start({ partial: false })?.scope).toBe('chat-a')
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['chat-a'])
  })

  it('ends a running countdown when the app leaves the foreground', () => {
    autoSend.arm('chat-a', 2000)
    autoSend.start({ partial: false })
    emitPageAppInactive()
    expect(autoSend.getSnapshot()).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })
})
