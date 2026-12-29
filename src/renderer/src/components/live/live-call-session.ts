import { useAppStore } from '@/store'
import { LiveAgentOnlyLane, type LiveLaneNotice } from '#shared/live/live-agent-only-lane'
import type { LiveClock, LiveTurn } from '#shared/live/live-session-protocol'
import { LiveTurnTaking, type LiveLatePhrase } from '#shared/live/live-turn-taking'
import { LiveCallSpeechOwners } from './live-call-speech-owners'
import type { VoiceSettings } from '#shared/speech/speech-types'
import { captureDictationContext } from '../dictation/dictation-context'
import { dispatchDictationControl } from '../dictation/dictation-control-events'
import {
  showDictationDisabledToast,
  showDictationNoModelToast,
  showDictationStartErrorToast,
  showMicrophoneDisconnectedToast
} from '../dictation/dictation-toasts'
import { keepLiveCallText, liveCallBridge } from './live-call-bridges'
import { delay, dictationIdle, refusedSoon } from './live-call-handover'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import { IDLE_LIVE_CALL, liveCallStore, type LiveCallControls } from './live-call-store'

// How long a closed mic's last words may take to come back as text.
const LAST_WORDS_TIMEOUT_MS = 2500
const NOTICE_MS = 2500

export type LiveCallCapture = {
  start(options: {
    bufferAudio: boolean
    sessionId: string
    microphoneDeviceId: string | null
    microphoneDeviceLabel: string | null
    onCaptureLost: () => void
  }): Promise<void>
  stop(): void
  flushBufferedAudio(): Promise<void>
}

type ActiveCall = {
  id: string
  scopeKey: string
  turn: LiveTurnTaking
  lane: LiveAgentOnlyLane
  /** The speech session the open mic feeds; null while muted. */
  micSession: string | null
  waiting: readonly LiveTurn[]
  /** Set once the call ends: what is still heard goes to the message box, not to the agent. */
  kept: string[] | null
  heardAnything: boolean
}

/** One open-mic conversation at a time: the mic, its speech sessions, and the turns they become. */
export class LiveCallSession implements LiveCallControls {
  private call: ActiveCall | null = null
  private readonly owners = new LiveCallSpeechOwners<ActiveCall>()
  private readonly stopped = new Map<string, () => void>()
  private micRun = 0
  private noticeTimer: ReturnType<typeof setTimeout> | null = null

  private readonly clock: LiveClock = {
    now: () => performance.now(),
    setTimer: (run, ms) => {
      const timer = setTimeout(() => {
        run()
        this.sync()
      }, ms)
      return () => clearTimeout(timer)
    }
  }

  private closing: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly capture: LiveCallCapture,
    private readonly voice: () => VoiceSettings | undefined
  ) {}

  start = (scopeKey: string): void => {
    void this.begin(scopeKey)
  }

  /** Resolves once the call's last words have arrived. */
  end = (): Promise<void> => this.finish()

  setMuted = (muted: boolean): void => {
    const call = this.call
    const { phase } = liveCallStore.getState()
    if (!call || phase === 'idle') {
      return
    }
    if (!muted) {
      if (phase === 'muted') {
        void this.openMic(call)
      }
      return
    }
    if (phase !== 'muted') {
      const startedAt = performance.now()
      this.closeMic(call)
      performance.measure('live-call-mute', { start: startedAt, end: performance.now() })
      liveCallStore.setState({ phase: 'muted' })
      this.sync()
    }
  }

  sendNow = (): void => {
    this.call?.turn.endTurn('explicit')
    this.sync()
  }

  /** The selected speech model changed: the next words go to the new one, the heard ones stay. */
  modelChanged(modelId: string | undefined): void {
    const call = this.call
    const state = liveCallStore.getState()
    if (!call || !modelId || state.modelId === modelId) {
      return
    }
    if (state.phase === 'muted') {
      liveCallStore.setState({ modelId })
      return
    }
    this.closeMic(call)
    void this.openMic(call)
  }

  partial(sessionId: string, text: string): void {
    this.owners.partial(sessionId, text)
    this.sync()
  }

  final(sessionId: string, text: string): void {
    this.owners.final(sessionId, text)
    this.sync()
  }

  pending(sessionId: string, pending: boolean): void {
    this.owners.pending(sessionId, pending)
    this.sync()
  }

  sessionStopped(sessionId: string): void {
    this.stopped.get(sessionId)?.()
  }

  sessionFailed(sessionId: string, error: string): void {
    const call = this.owners.get(sessionId)?.call
    if (!call || call.micSession !== sessionId || call !== this.call) {
      return
    }
    showDictationStartErrorToast(error)
    this.setMuted(true)
  }

  private async begin(scopeKey: string): Promise<void> {
    if (this.call) {
      return
    }
    const voice = this.voice()
    if (!voice?.sttModel) {
      showDictationNoModelToast()
      return
    }
    if (!voice.enabled) {
      showDictationDisabledToast()
      return
    }
    const lane = new LiveAgentOnlyLane(() => liveCallBridge(scopeKey), this.clock, {
      onOutbox: (turns) => {
        call.waiting = turns
        this.sync()
      },
      onNotice: (notice) => this.notice(notice)
    })
    const turn = new LiveTurnTaking(this.clock, (input) => {
      if (!call.kept) {
        lane.accept(input)
      } else if (input.type === 'turn_end') {
        call.kept.push(input.turn.text)
      }
    })
    const call: ActiveCall = {
      id: createNonSecureContextUuid(),
      scopeKey,
      turn,
      lane,
      micSession: null,
      waiting: [],
      kept: null,
      heardAnything: false
    }
    this.call = call
    liveCallStore.setState({
      ...IDLE_LIVE_CALL,
      phase: 'starting',
      scopeKey,
      modelId: voice.sttModel
    })
    // Dictation lands its words before the call takes the microphone.
    if (useAppStore.getState().dictationState !== 'idle') {
      dispatchDictationControl('stop')
      await dictationIdle()
    }
    // A Mute pressed during that wait stays: the microphone opens on Unmute.
    if (this.call === call && !call.micSession && liveCallStore.getState().phase !== 'muted') {
      await this.openMic(call)
    }
  }

  private async openMic(call: ActiveCall): Promise<void> {
    const voice = this.voice()
    const modelId = voice?.sttModel
    if (!modelId) {
      void this.end()
      return
    }
    const attempt = ++this.micRun
    const current = (): boolean => this.call === call && this.micRun === attempt
    const sessionId = `live-${createNonSecureContextUuid()}`
    this.owners.set(sessionId, call)
    call.micSession = sessionId
    liveCallStore.setState({ phase: 'starting', modelId })
    try {
      // Buffered from the first sample, so words said while the model loads are heard.
      await this.capture.start({
        bufferAudio: true,
        sessionId,
        microphoneDeviceId: voice.microphoneDeviceId ?? null,
        microphoneDeviceLabel: voice.microphoneDeviceLabel ?? null,
        onCaptureLost: () => {
          if (current()) {
            showMicrophoneDisconnectedToast()
            this.setMuted(true)
          }
        }
      })
      if (!current()) {
        this.owners.delete(sessionId)
        return
      }
      await window.api.speech.startDictation(modelId, captureDictationContext(), sessionId, {
        openMic: true,
        call: call.id
      })
      if (!current()) {
        void window.api.speech.cancelDictation(sessionId).catch(() => undefined)
        this.owners.delete(sessionId)
        return
      }
      await this.capture.flushBufferedAudio()
      if (current()) {
        liveCallStore.setState({ phase: 'listening' })
      }
    } catch (error) {
      if (!current()) {
        return
      }
      this.capture.stop()
      this.owners.delete(sessionId)
      call.micSession = null
      showDictationStartErrorToast(String(error))
      if (call.heardAnything || call.waiting.length > 0) {
        // The words already heard stay; the call waits muted for another try.
        liveCallStore.setState({ phase: 'muted' })
      } else {
        void this.end()
      }
    }
  }

  /** Closes the capture device now. The words already spoken still arrive, through `lastWords`. */
  private closeMic(call: ActiveCall): Promise<unknown> {
    this.micRun += 1
    this.capture.stop()
    const sessionId = call.micSession
    call.micSession = null
    const owner = sessionId ? this.owners.get(sessionId) : undefined
    if (sessionId && owner) {
      owner.late = call.turn.handOff()
      // Why chained: End right after Mute must also wait for the words of the session Mute is still closing.
      this.closing = Promise.all([this.closing, this.lastWords(sessionId, call, owner.late)])
    }
    return this.closing
  }

  private async lastWords(id: string, call: ActiveCall, late: LiveLatePhrase): Promise<void> {
    const stopped = new Promise<void>((resolve) => this.stopped.set(id, resolve))
    await window.api.speech.stopDictation(id).catch(() => undefined)
    await Promise.race([stopped, delay(LAST_WORDS_TIMEOUT_MS)])
    this.stopped.delete(id)
    this.owners.delete(id)
    // Why the message box: words that were shown but never confirmed, as when recognition failed, are the user's to send.
    const shown = late.settle()
    if (shown && call.kept) {
      call.turn.endTurn('explicit')
      call.kept.push(shown)
    } else if (shown) {
      keepLiveCallText(call.scopeKey, shown)
    }
    this.sync()
  }

  private async finish(): Promise<void> {
    const call = this.call
    if (!call) {
      // A second End must not report the call over while the first still waits for its last words.
      return this.closing.then(() => undefined)
    }
    this.call = null
    const { unsent, refused } = call.lane.close()
    const kept = unsent.map((turn) => turn.text)
    call.kept = kept
    liveCallStore.setState(IDLE_LIVE_CALL)
    await this.closeMic(call)
    call.turn.endTurn('explicit')
    // Why waited for: a turn the chat is still deciding on is kept only if the chat turns it down, or it could be sent twice.
    const back = await refusedSoon(refused, LAST_WORDS_TIMEOUT_MS, (text) =>
      keepLiveCallText(call.scopeKey, text)
    )
    // Never lost: what the chat did not take goes into its message box.
    keepLiveCallText(call.scopeKey, [back, ...kept].filter(Boolean).join(' '))
  }

  private notice(notice: LiveLaneNotice): void {
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer)
    }
    liveCallStore.setState({ notice })
    this.noticeTimer = setTimeout(() => liveCallStore.setState({ notice: null }), NOTICE_MS)
  }

  private sync(): void {
    const call = this.call
    if (!call) {
      return
    }
    liveCallStore.setState({
      // Copied: the turn hands out its own array, which a store would see as unchanged.
      segments: [...call.turn.segments],
      hearing: call.turn.isHearing,
      waiting: call.waiting.map((turn) => turn.text)
    })
  }
}
