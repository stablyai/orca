import type { NativeChatMessage } from '../../../../../src/shared/native-chat/native-chat-types'
import {
  lastUserMessageId,
  type VoiceCallTurnSent
} from '../../../../../src/shared/speech/voice-call/voice-call-turn-replies'
import { voiceCallReply } from './mobile-voice-call-reply'

export type MobileVoiceCallPhase = 'off' | 'listening' | 'thinking' | 'speaking'
export type MobileVoiceCallState = {
  phase: MobileVoiceCallPhase
  muted: boolean
  /** The last reply couldn't be spoken; shown until the next turn is sent. */
  unspoken?: boolean
}

// The pause after speech that ends the user's turn.
export const END_OF_TURN_MS = 1500
// A mic left open with nothing said mutes the call.
const NO_SPEECH_MUTE_MS = 60_000
const LISTEN_POLL_MS = 150
// The transcript can trail the turn's end: wait this long for a reply before giving up.
const REPLY_WAIT_MS = 20_000
// Speak once the reply has stopped changing for this long, so a half-saved reply isn't read.
const REPLY_SETTLE_MS = 600
// Lets the voice's tail leave the speaker before the mic opens again.
const ECHO_GUARD_MS = 400

export type MobileVoiceCallEnd = 'ended' | 'failed' | 'stopped' | 'replaced'

export type MobileVoiceCallDeps = {
  /** Calls `ready` once no other dictation holds the mic, finishing one if needed; returns a cancel. */
  whenMicFree: (ready: () => void) => () => void
  /** Opens the mic for one turn; false when dictation can't start now. */
  listen: (sink: { deliver: (text: string) => Promise<boolean>; failed: () => void }) => boolean
  /** Stops the mic and delivers what it heard. */
  finishListening: () => void
  /** Closes the mic and drops what it heard. */
  cancelListening: () => void
  /** When the open mic last heard speech; 0 before any. */
  lastSpeechAt: () => number
  send: (text: string) => Promise<boolean>
  speak: (replyId: string, markdown: string) => Promise<MobileVoiceCallEnd>
  stopSpeaking: () => void
  onChange: (state: MobileVoiceCallState) => void
}

export type MobileVoiceCallSession = {
  start: () => void
  end: () => void
  toggleMute: () => void
  skipSpeaking: () => void
  /** The chat's transcript, and whether its turn is still running or waiting on the user. */
  update: (messages: readonly NativeChatMessage[], working: boolean) => void
  /** The mic or speaker was taken for something else (typed dictation, another Read aloud). */
  interrupted: () => void
}

/**
 * One spoken back-and-forth: listen, send the words once after a pause, read the reply to that
 * message, listen again. The mic is never open while the call speaks.
 */
export function createMobileVoiceCallSession(deps: MobileVoiceCallDeps): MobileVoiceCallSession {
  let state: MobileVoiceCallState = { phase: 'off', muted: false }
  let messages: readonly NativeChatMessage[] = []
  let working = false
  let turn: VoiceCallTurnSent | null = null
  // Every new listen, speak or end takes the next number; late callbacks check it is still theirs.
  let generation = 0
  let micOpen = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  let stopWaiting: (() => void) | undefined

  const set = (next: Partial<MobileVoiceCallState>): void => {
    state = { ...state, ...next }
    deps.onChange(state)
  }
  const clearTimers = (): void => {
    clearTimeout(timer)
    clearInterval(poll)
    stopWaiting?.()
  }
  const closeMic = (): void => {
    clearInterval(poll)
    stopWaiting?.()
    if (micOpen) {
      micOpen = false
      deps.cancelListening()
    }
  }
  const mute = (): void => {
    closeMic()
    set({ muted: true })
  }

  function listen(): void {
    clearTimers()
    turn = null
    const mine = ++generation
    set({ phase: 'listening' })
    if (state.muted) {
      return
    }
    stopWaiting = deps.whenMicFree(() => {
      if (mine === generation) {
        openMic(mine)
      }
    })
  }

  function openMic(mine: number): void {
    const openedAt = Date.now()
    let finishing = false
    micOpen = true
    const started = deps.listen({
      deliver: (text) => {
        if (mine === generation && micOpen) {
          micOpen = false
          clearInterval(poll)
          return send(text)
        }
        return Promise.resolve(false)
      },
      failed: () => {
        if (mine === generation && micOpen) {
          micOpen = false
          clearInterval(poll)
          set({ muted: true })
        }
      }
    })
    if (!started) {
      micOpen = false
      set({ muted: true })
      return
    }
    poll = setInterval(() => {
      const heard = deps.lastSpeechAt()
      if (finishing) {
        return
      }
      if (heard >= openedAt && Date.now() - heard >= END_OF_TURN_MS) {
        finishing = true
        deps.finishListening()
      } else if (heard < openedAt && Date.now() - openedAt >= NO_SPEECH_MUTE_MS) {
        mute()
      }
    }, LISTEN_POLL_MS)
  }

  async function send(text: string): Promise<boolean> {
    const mine = ++generation
    const sent = { text, after: lastUserMessageId(messages) }
    set({ phase: 'thinking', unspoken: false })
    const accepted = await deps.send(text).catch(() => false)
    if (mine !== generation) {
      return accepted
    }
    if (!accepted) {
      // The chat shows why; the call waits for the user rather than sending again.
      set({ phase: 'listening', muted: true })
      return false
    }
    turn = sent
    await0()
    return true
  }

  // Waiting on the reply: every transcript or turn change restarts the wait.
  function await0(): void {
    if (state.phase !== 'thinking' || !turn) {
      return
    }
    clearTimeout(timer)
    const reply = voiceCallReply(messages, turn)
    if (working && !reply?.closed) {
      return
    }
    timer = setTimeout(
      () => (reply ? void speak(reply.id, reply.markdown) : listen()),
      reply ? REPLY_SETTLE_MS : REPLY_WAIT_MS
    )
  }

  async function speak(replyId: string, markdown: string): Promise<void> {
    const mine = ++generation
    turn = null
    set({ phase: 'speaking' })
    const how = await deps.speak(replyId, markdown)
    if (mine !== generation) {
      return
    }
    if (how === 'replaced') {
      set({ phase: 'listening', muted: true })
      return
    }
    if (how === 'failed') {
      set({ unspoken: true })
    }
    timer = setTimeout(listen, ECHO_GUARD_MS)
  }

  function end(): void {
    if (state.phase === 'off') {
      return
    }
    const speaking = state.phase === 'speaking'
    generation++
    clearTimers()
    closeMic()
    turn = null
    set({ phase: 'off', muted: false, unspoken: false })
    if (speaking) {
      deps.stopSpeaking()
    }
  }

  return {
    start() {
      if (state.phase === 'off') {
        set({ muted: false })
        listen()
      }
    },
    end,
    toggleMute() {
      if (state.phase === 'off') {
        return
      }
      if (!state.muted) {
        mute()
        return
      }
      set({ muted: false })
      if (state.phase === 'listening') {
        listen()
      }
    },
    skipSpeaking() {
      if (state.phase === 'speaking') {
        generation++
        deps.stopSpeaking()
        listen()
      }
    },
    update(nextMessages, nextWorking) {
      messages = nextMessages
      working = nextWorking
      await0()
    },
    interrupted() {
      if (state.phase === 'off') {
        return
      }
      if (state.phase === 'speaking') {
        generation++
        clearTimers()
        deps.stopSpeaking()
        set({ phase: 'listening', muted: true })
        return
      }
      // The mic now belongs to someone else, so drop ours without cancelling theirs.
      micOpen = false
      clearInterval(poll)
      stopWaiting?.()
      set({ muted: true })
    }
  }
}
