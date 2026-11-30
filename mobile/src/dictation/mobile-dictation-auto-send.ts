import type { MobileSpeechSetup } from './mobile-dictation-setup'
import {
  DEFAULT_DICTATION_AUTO_SEND_DELAY_MS,
  dictationAutoSendDelayMs
} from '../../../src/shared/speech/dictation/dictation-auto-send'

// Null when the setting is off or the computer predates it.
export function mobileDictationAutoSendDelayMs(
  setup: Pick<MobileSpeechSetup, 'autoSendAfterDictation' | 'autoSendDelayMs'>
): number | null {
  if (setup.autoSendAfterDictation !== true) {
    return null
  }
  return dictationAutoSendDelayMs({
    autoSendDelayMs: setup.autoSendDelayMs ?? DEFAULT_DICTATION_AUTO_SEND_DELAY_MS
  })
}

export type MobileDictationAutoSendCountdown = {
  readonly scope: string
  readonly conversation: string
  readonly deadline: number
  readonly delayMs: number
  /** The draft its dictation left. */
  readonly draft: string
}

type AutoSendSender = { readonly send: () => void; readonly readDraft: () => string }
type WatchDrafts = (onChange: () => void) => () => void

// One dictation, at most one send.
export class MobileDictationAutoSend {
  private armed: {
    readonly scope: string
    readonly delayMs: number
    readonly conversation: string
  } | null = null
  private countdown: MobileDictationAutoSendCountdown | null = null
  private conversation: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly senders = new Map<string, AutoSendSender>()
  private readonly listeners = new Set<() => void>()
  private readonly watchDrafts: WatchDrafts
  private stopWatchingDrafts: (() => void) | null = null

  // Every draft write reaches the store's listeners, so it is watched only while a countdown runs.
  constructor(watchDrafts: WatchDrafts) {
    this.watchDrafts = watchDrafts
  }

  arm(chatScope: string | null, delayMs: number | null): void {
    this.withdraw()
    const conversation = this.conversation
    this.armed =
      chatScope !== null && delayMs !== null && conversation !== null
        ? { scope: chatScope, delayMs, conversation }
        : null
  }

  // A replaced agent session or terminal is another conversation, so a send armed for the old one never lands there.
  sendsTo(conversation: string): void {
    this.conversation = conversation
    const pending = this.countdown ?? this.armed
    if (pending && pending.conversation !== conversation) {
      this.withdraw()
    }
  }

  readonly withdraw = (): void => {
    this.armed = null
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.publish(null)
  }

  start({ partial }: { partial: boolean }): MobileDictationAutoSendCountdown | null {
    const armed = this.armed
    this.armed = null
    const draftOwner = armed && this.senders.get(armed.scope)
    // A failure that hands over the words heard so far leaves them a draft.
    if (partial || !armed || !draftOwner) {
      return null
    }
    const countdown = {
      scope: armed.scope,
      conversation: armed.conversation,
      deadline: Date.now() + armed.delayMs,
      delayMs: armed.delayMs,
      draft: draftOwner.readDraft()
    }
    this.timer = setTimeout(() => {
      this.timer = null
      const sender = this.senders.get(armed.scope)
      if (!sender || this.draftMoved(countdown)) {
        this.withdraw()
        return
      }
      this.publish(null)
      sender.send()
    }, armed.delayMs)
    this.publish(countdown)
    return countdown
  }

  /** `readDraft` lets any edit to the draft besides its own dictation (a queued edit's returned text) take over. */
  register(scope: string, send: () => void, readDraft: () => string): () => void {
    const sender: AutoSendSender = { send, readDraft }
    this.senders.set(scope, sender)
    return () => {
      // A newer composer for this chat replaced this one, and the send is now its to make.
      if (this.senders.get(scope) !== sender) {
        return
      }
      this.senders.delete(scope)
      if (this.armed?.scope === scope || this.countdown?.scope === scope) {
        this.withdraw()
      }
    }
  }

  /** The countdown's chat may have had its draft edited; if so, it stays a draft. */
  private readonly draftChanged = (): void => {
    if (this.countdown && this.draftMoved(this.countdown)) {
      this.withdraw()
    }
  }

  private draftMoved(countdown: MobileDictationAutoSendCountdown): boolean {
    const sender = this.senders.get(countdown.scope)
    return sender !== undefined && sender.readDraft() !== countdown.draft
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  readonly getSnapshot = (): MobileDictationAutoSendCountdown | null => this.countdown

  private publish(next: MobileDictationAutoSendCountdown | null): void {
    if (this.countdown === next) {
      return
    }
    this.countdown = next
    if (next && !this.stopWatchingDrafts) {
      this.stopWatchingDrafts = this.watchDrafts(this.draftChanged)
    } else if (!next && this.stopWatchingDrafts) {
      this.stopWatchingDrafts()
      this.stopWatchingDrafts = null
    }
    for (const listener of this.listeners) {
      listener()
    }
  }
}
