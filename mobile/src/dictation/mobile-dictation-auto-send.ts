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
type Watch = (onChange: () => void) => () => void

export type MobileDictationAutoSendWatches = {
  /** Every draft write on the phone. */
  readonly drafts: Watch
  /** A native Modal presenting, which covers the composer and its Cancel. */
  readonly modalShown: Watch
  /** The shell's leave: iOS inactive, or Android's window blur (the shade, the app switcher). */
  readonly appLeaves: Watch
}

// One dictation, at most one send.
export class MobileDictationAutoSend {
  private armed: {
    readonly scope: string
    readonly delayMs: number
    readonly conversation: string
    /** The app left the foreground since Start, and no tap has shown the user is back. */
    readonly away: boolean
    /** The computer's switch, read again since Start, is still on. */
    readonly confirmed: boolean
  } | null = null
  private armings = 0
  private countdown: MobileDictationAutoSendCountdown | null = null
  private conversation: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly senders = new Map<string, AutoSendSender>()
  private readonly listeners = new Set<() => void>()
  private readonly watches: MobileDictationAutoSendWatches
  private stopWatchingDrafts: (() => void) | null = null
  private stopWatchingScreen: (() => void) | null = null

  // These fan out to every listener, so each is watched only while it can matter: drafts during a
  // countdown, the screen from arming until the send.
  constructor(watches: MobileDictationAutoSendWatches) {
    this.watches = watches
  }

  /** Only a chat whose composer has a Send of its own arms; every other dictation keeps no state.
   *  `readDelayMs` reads the computer's switch afresh: off, unreadable or not back by Stop keeps the draft. */
  arm(
    chatScope: string | null,
    delayMs: number | null,
    readDelayMs: () => Promise<number | null>
  ): void {
    this.withdraw()
    const conversation = this.conversation
    this.armed =
      chatScope !== null && delayMs !== null && conversation !== null && this.senders.has(chatScope)
        ? { scope: chatScope, delayMs, conversation, away: false, confirmed: false }
        : null
    this.watchScreen()
    if (this.armed) {
      const arming = ++this.armings
      void readDelayMs().then(
        (fresh) => this.confirm(arming, fresh),
        () => this.confirm(arming, null)
      )
    }
  }

  private confirm(arming: number, delayMs: number | null): void {
    if (arming !== this.armings || !this.armed) {
      return
    }
    if (delayMs === null) {
      this.withdraw()
    } else {
      this.armed = { ...this.armed, delayMs, confirmed: true }
    }
  }

  /** A tap on the page: the user is in front of it, whatever the app left for meanwhile. */
  present(): void {
    if (this.armed?.away) {
      this.armed = { ...this.armed, away: false }
    }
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
    // A failure that hands over the words heard so far leaves them a draft, and so does a dictation
    // that may have finished under the shade: the shell says when the app leaves, never when it is back.
    if (partial || !armed || armed.away || !armed.confirmed || !draftOwner) {
      this.watchScreen()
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

  // The first microphone prompt leaves too, so a leave before the words land only keeps them a draft
  // unless a tap shows the user is back; one during the countdown ends it.
  private readonly appLeft = (): void => {
    if (this.countdown) {
      this.withdraw()
    } else if (this.armed) {
      this.armed = { ...this.armed, away: true }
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

  private watchScreen(): void {
    const pending = this.armed !== null || this.countdown !== null
    if (pending && !this.stopWatchingScreen) {
      const stops = [this.watches.modalShown(this.withdraw), this.watches.appLeaves(this.appLeft)]
      this.stopWatchingScreen = () => {
        for (const stop of stops) {
          stop()
        }
      }
    } else if (!pending && this.stopWatchingScreen) {
      this.stopWatchingScreen()
      this.stopWatchingScreen = null
    }
  }

  private publish(next: MobileDictationAutoSendCountdown | null): void {
    const changed = this.countdown !== next
    this.countdown = next
    if (next && !this.stopWatchingDrafts) {
      this.stopWatchingDrafts = this.watches.drafts(this.draftChanged)
    } else if (!next && this.stopWatchingDrafts) {
      this.stopWatchingDrafts()
      this.stopWatchingDrafts = null
    }
    this.watchScreen()
    if (!changed) {
      return
    }
    for (const listener of this.listeners) {
      listener()
    }
  }
}
