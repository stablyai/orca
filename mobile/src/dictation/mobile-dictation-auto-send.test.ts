import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MobileDictationAutoSend } from './mobile-dictation-auto-send'
import {
  editMobileNativeChatDraft,
  readMobileNativeChatDraftText,
  setMobileNativeChatDraftText
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-store'
import {
  answerInMobileNativeChatBox,
  readMobileNativeChatBoxQuestion,
  subscribeMobileNativeChatDrafts
} from '../session/native-chat/composer/drafts/mobile-native-chat-draft-table'
import { subscribeModalShown } from '../components/sheets/modal-shown-signal'
import {
  emitPageAppInactive,
  onPageAppInactive
} from '../mobile-web-shell/bridge/page-lifecycle/bridge-app-inactive'

// What a chat composer registers: where its Send goes in the chat, and what it would send.
const readDraftOf = (scope: string) => () => ({
  question: readMobileNativeChatBoxQuestion(scope),
  text: readMobileNativeChatDraftText(scope)
})
const readChatA = readDraftOf('chat-a')

describe('MobileDictationAutoSend', () => {
  let autoSend: MobileDictationAutoSend
  let sent: string[]
  let stale: () => void
  const sendSwitchOn = async () => 2000

  // Arming reads the computer's switch afresh, so a countdown starts only once that read is back.
  const arm = async (scope: string, readDelayMs: () => Promise<number | null> = sendSwitchOn) => {
    autoSend.arm(scope, 2000, readDelayMs)
    await Promise.resolve()
    await Promise.resolve()
  }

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

  it('sends a dictated chat message once when its countdown ends', async () => {
    await arm('chat-a')
    expect(autoSend.start({ partial: false })?.scope).toBe('chat-a')
    vi.advanceTimersByTime(2000)
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['chat-a'])
  })

  it("keeps a failed dictation's words so far as a draft", async () => {
    await arm('chat-a')
    expect(autoSend.start({ partial: true })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('keeps the draft when the agent session behind the chat is replaced mid-countdown', async () => {
    await arm('chat-a')
    autoSend.start({ partial: false })
    autoSend.sendsTo('session-2')
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it("keeps the countdown when a newer composer for the same chat replaces the old one's Send", async () => {
    const replaced = autoSend.register('chat-a', () => sent.push('newer'), readChatA)
    await arm('chat-a')
    autoSend.start({ partial: false })
    stale()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['newer'])
    replaced()
  })

  it('keeps the draft when the switch, read afresh as dictation starts, is off or unreadable on the computer', async () => {
    await arm('chat-a', async () => null)
    expect(autoSend.start({ partial: false })).toBeNull()
    await arm('chat-a', () => Promise.reject(new Error('offline')))
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('counts down while the fresh read of the switch is out, and sends only on its own "on" back by the end', async () => {
    const answers: ((delayMs: number | null) => void)[] = []
    const readLater = () =>
      new Promise<number | null>((resolve) => {
        answers.push(resolve)
      })
    autoSend.arm('chat-a', 2000, readLater)
    expect(autoSend.start({ partial: false })?.scope).toBe('chat-a')
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
    autoSend.arm('chat-a', 2000, readLater)
    autoSend.arm('chat-a', 2000, readLater)
    // An earlier dictation's late "off" is not this one's answer.
    answers[1](null)
    await Promise.resolve()
    autoSend.start({ partial: false })
    vi.advanceTimersByTime(1000)
    answers[2](2000)
    await Promise.resolve()
    vi.advanceTimersByTime(1000)
    expect(sent).toEqual(['chat-a'])
  })

  it('never sends a draft whose composer registers no Send, like a queued-message edit or a group room', async () => {
    await arm('queued-edit:1')
    expect(autoSend.start({ partial: false })).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('keeps the draft when anything but its dictation edits it after Start, like a queued send handing text back', async () => {
    const chat = 'host\0worktree-1\0tab-1'
    autoSend.register(chat, () => sent.push(readMobileNativeChatDraftText(chat)), readDraftOf(chat))
    const dictate = (words: string) =>
      autoSend.insert(() => {
        editMobileNativeChatDraft(chat, (draft) => `${draft}${words}`)
        return true
      })
    await arm(chat)
    dictate('first words')
    autoSend.start({ partial: false })
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['first words'])
    setMobileNativeChatDraftText(chat, '')
    await arm(chat)
    editMobileNativeChatDraft(chat, 'the queued message')
    dictate(' and more words')
    expect(autoSend.start({ partial: false })).toBeNull()
    await arm(chat)
    dictate(' and the rest')
    autoSend.start({ partial: false })
    editMobileNativeChatDraft(chat, (draft) => `${draft}\n\nanother queued message`)
    expect(autoSend.getSnapshot()).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['first words'])
  })

  it("keeps the draft when the chat's Send would go elsewhere, like its own message instead of the answer dictated", async () => {
    const chat = 'host\0worktree-1\0tab-2'
    autoSend.register(chat, () => sent.push(readMobileNativeChatDraftText(chat)), readDraftOf(chat))
    setMobileNativeChatDraftText(chat, 'Yes')
    const stopAnswering = answerInMobileNativeChatBox(chat, 'question-1')
    await arm(chat)
    autoSend.insert(() => {
      editMobileNativeChatDraft(chat, 'Yes')
      return true
    })
    autoSend.start({ partial: false })
    stopAnswering()
    expect(autoSend.getSnapshot()).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })

  it('keeps the words a draft when the app left the foreground before they landed, until a tap shows the user is back', async () => {
    await arm('chat-a')
    // Android's shade, pulled down while the dictation starts, sends the shell's only leave.
    emitPageAppInactive()
    expect(autoSend.start({ partial: false })).toBeNull()
    await arm('chat-a')
    // The first microphone prompt leaves too; tapping Stop afterwards shows the user is back.
    emitPageAppInactive()
    autoSend.present()
    expect(autoSend.start({ partial: false })?.scope).toBe('chat-a')
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual(['chat-a'])
  })

  it('ends a running countdown when the app leaves the foreground', async () => {
    await arm('chat-a')
    autoSend.start({ partial: false })
    emitPageAppInactive()
    expect(autoSend.getSnapshot()).toBeNull()
    vi.advanceTimersByTime(2000)
    expect(sent).toEqual([])
  })
})
