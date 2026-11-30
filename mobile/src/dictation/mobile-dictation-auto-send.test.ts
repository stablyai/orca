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

  it('never sends a draft whose composer registers no Send, like a queued-message edit or a group room', () => {
    autoSend.arm('queued-edit:1', 2000)
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })
  it('keeps the draft when something besides the field edits it mid-countdown, like a queued edit handing text back', () => {
    const chat = 'host\0worktree-1\0tab-1'
    autoSend.register(
      chat,
      () => sent.push(readMobileNativeChatDraftText(chat)),
      () => readMobileNativeChatDraftText(chat)
    )
    setMobileNativeChatDraftText(chat, 'what was dictated')
    autoSend.arm(chat, 2000)
    autoSend.start({ partial: false })
    // A queued message's edit returns its text to the chat's draft, outside the field's handlers.
    editMobileNativeChatDraft(chat, (draft) => `${draft}\n\nthe queued message`)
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
