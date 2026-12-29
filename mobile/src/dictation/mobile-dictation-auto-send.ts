import type { MobileSpeechSetup } from './mobile-dictation-setup'
import { dictationAutoSendDelayMs } from '../../../src/shared/speech/dictation/dictation-auto-send'

// Null when the setting is off or the computer predates it.
export function mobileDictationAutoSendDelayMs(
  setup: Pick<MobileSpeechSetup, 'autoSendAfterDictation' | 'autoSendDelayMs'>
): number | null {
  if (setup.autoSendAfterDictation !== true) {
    return null
  }
  return dictationAutoSendDelayMs(setup)
}

export type MobileDictationAutoSendCountdown = {
  readonly scope: string
  readonly conversation: string
  readonly deadline: number
  readonly delayMs: number
}

/** What the chat's Send would send now: the question its box answers (null for the chat's own message) and the text. */
export type MobileDictationAutoSendDraft = {
  readonly question: string | null
  readonly text: string
}

type AutoSendSender = {
  readonly send: () => void
  readonly readDraft: () => MobileDictationAutoSendDraft
}
type Watch = (onChange: () => void) => () => void

export type MobileDictationAutoSendWatches = {
  /** Every draft write on the phone. */
  readonly drafts: Watch
  /** A native Modal presenting, which covers the composer and its Cancel. */
  readonly modalShown: Watch
  /** The shell's leave: iOS inactive, or Android's window blur (the shade, the app switcher). */
  readonly appLeaves: Watch
}

/** One dictation that may send itself, from Start until its send or the first reason to keep its draft. */
type MobileDictationAutoSendRun = {
  readonly scope: string
  readonly conversation: string
  /** The question its words answer, or null for the chat's message; a Send anywhere else isn't this run's. */
  readonly question: string | null
  delayMs: number
  /** The draft as this dictation left it; any other edit takes over. */
  draft: string
  /** The app left the foreground since Start, and no tap has shown the user is back. */
  away: boolean
  /** The computer's switch, read again since Start, came back on. The deadline requires it. */
  confirmed: boolean
}

// One dictation, at most one send.
export class MobileDictationAutoSend {
  private run: MobileDictationAutoSendRun | null = null
  private countdown: MobileDictationAutoSendCountdown | null = null
  private conversation: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The dictation's own words are landing, so a draft write now isn't an edit. */
  private inserting = false
  private readonly senders = new Map<string, AutoSendSender>()
  private readonly listeners = new Set<() => void>()
  private readonly watches: MobileDictationAutoSendWatches
  private stopWatching: (() => void) | null = null

  // These fan out to every listener, so they are watched only while a run is pending.
  constructor(watches: MobileDictationAutoSendWatches) {
    this.watches = watches
  }

  /** Only a chat whose composer has a Send of its own arms; every other dictation keeps no state.
   *  `readDelayMs` reads the computer's switch afresh: off or unreadable keeps the draft, and so does
   *  no answer by the end of the countdown. */
  arm(
    chatScope: string | null,
    delayMs: number | null,
    readDelayMs: () => Promise<number | null>
  ): void {
    this.withdraw()
    const sender = chatScope === null ? undefined : this.senders.get(chatScope)
    if (chatScope === null || delayMs === null || this.conversation === null || !sender) {
      return
    }
    const { question, text } = sender.readDraft()
    const run: MobileDictationAutoSendRun = {
      scope: chatScope,
      conversation: this.conversation,
      question,
      delayMs,
      draft: text,
      away: false,
      confirmed: false
    }
    this.run = run
    const stops = [
      this.watches.drafts(this.draftChanged),
      this.watches.modalShown(this.withdraw),
      this.watches.appLeaves(this.appLeft)
    ]
    this.stopWatching = () => {
      for (const stop of stops) {
        stop()
      }
    }
    void readDelayMs().then(
      (fresh) => this.confirm(run, fresh),
      () => this.confirm(run, null)
    )
  }

  private confirm(run: MobileDictationAutoSendRun, delayMs: number | null): void {
    if (this.run !== run) {
      return
    }
    if (delayMs === null) {
      this.withdraw()
      return
    }
    run.confirmed = true
    if (!this.countdown) {
      run.delayMs = delayMs
    }
  }

  /** A tap on the page: the user is in front of it, whatever the app left for meanwhile. */
  present(): void {
    if (this.run) {
      this.run.away = false
    }
  }

  // A replaced agent session or terminal is another conversation, so a send armed for the old one never lands there.
  sendsTo(conversation: string): void {
    this.conversation = conversation
    if (this.run && this.run.conversation !== conversation) {
      this.withdraw()
    }
  }

  readonly withdraw = (): void => {
    this.run = null
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.stopWatching?.()
    this.stopWatching = null
    this.publish(null)
  }

  /** Lands the dictation's own words through `write`, which the draft watch then takes as its draft. A
   *  refused write sent the words elsewhere, so the run ends. */
  insert(write: () => boolean): boolean {
    this.inserting = true
    let inserted = false
    try {
      inserted = write()
    } finally {
      this.inserting = false
    }
    const run = this.run
    if (!inserted) {
      this.withdraw()
    } else if (run) {
      run.draft = this.senders.get(run.scope)?.readDraft().text ?? run.draft
    }
    return inserted
  }

  start({ partial }: { partial: boolean }): MobileDictationAutoSendCountdown | null {
    const run = this.run
    // A failure that hands over the words heard so far leaves them a draft, and so does a dictation
    // that may have finished under the shade: the shell says when the app leaves, never when it is back.
    if (partial || !run || run.away || this.countdown) {
      this.withdraw()
      return null
    }
    const countdown = {
      scope: run.scope,
      conversation: run.conversation,
      deadline: Date.now() + run.delayMs,
      delayMs: run.delayMs
    }
    this.timer = setTimeout(() => {
      this.withdraw()
      const sender = this.senders.get(run.scope)
      // The countdown is the wait for the fresh read of the switch: no "on" by now keeps the draft.
      if (sender && run.confirmed && !this.draftMoved(run, sender)) {
        sender.send()
      }
    }, run.delayMs)
    this.publish(countdown)
    return countdown
  }

  /** `readDraft` lets any edit to the draft besides its own dictation (a queued edit's returned text) take over. */
  register(
    scope: string,
    send: () => void,
    readDraft: () => MobileDictationAutoSendDraft
  ): () => void {
    const sender: AutoSendSender = { send, readDraft }
    this.senders.set(scope, sender)
    return () => {
      // A newer composer for this chat replaced this one, and the send is now its to make.
      if (this.senders.get(scope) !== sender) {
        return
      }
      this.senders.delete(scope)
      if (this.run?.scope === scope) {
        this.withdraw()
      }
    }
  }

  // The first microphone prompt leaves too, so a leave before the words land only keeps them a draft
  // unless a tap shows the user is back; one during the countdown ends it.
  private readonly appLeft = (): void => {
    if (this.countdown) {
      this.withdraw()
    } else if (this.run) {
      this.run.away = true
    }
  }

  /** From Start, any edit to the run's draft but its dictation's own keeps it a draft. */
  private readonly draftChanged = (): void => {
    const run = this.run
    if (!run || this.inserting) {
      return
    }
    if (this.draftMoved(run, this.senders.get(run.scope))) {
      this.withdraw()
    }
  }

  // Its chat's Send would now send other words, or to another question or the chat's own message.
  private draftMoved(run: MobileDictationAutoSendRun, sender: AutoSendSender | undefined): boolean {
    const now = sender?.readDraft()
    return now === undefined || now.question !== run.question || now.text !== run.draft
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
    for (const listener of this.listeners) {
      listener()
    }
  }
}
