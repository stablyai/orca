import { LiveVoicePhoto } from '../../../../codex/app-server/live-voice-photo'
import { logVoiceCallEnd } from '../../../../codex/app-server/voice-call-log'
import { VoiceCaptions } from '../../../../codex/app-server/voice-captions'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import {
  LIVE_VOICE_MODEL,
  LIVE_VOICE_RECOVERY_MS
} from '../../../../../shared/agent-session/live-voice'
import type { RpcContext } from '../../core'
import { voiceChatTurns } from './voice-chat-turns'
import { openVoiceChat, type VoiceChat } from './voice-chat'

const START_TIMEOUT_MS = 42_000

function instructions({ sessionId, origin }: VoiceChat): string {
  return [
    'The person is talking to you on a live voice call. What they say arrives in <realtime_delegation>, photos they take arrive as images, and your replies are spoken to them.',
    'Do the work yourself with your tools.',
    'Reply in one to three short plain sentences, the outcome first. Never read out code, paths, URLs, IDs, tables or credentials.',
    ...(origin === sessionId
      ? []
      : [
          `This call was started from another chat about the same work. When you need what was said there, run \`orca agent read ${formatOrcaSessionAddress(origin)}\`.`
        ])
  ].join(' ')
}

function startFailure(reason: string): string {
  if (/401|unauthorized|sign in/i.test(reason)) {
    return 'Sign in to Codex again on this computer with an eligible ChatGPT subscription.'
  }
  if (/429|rate limit/i.test(reason)) {
    return 'Codex reached a voice usage limit. Try again later.'
  }
  if (/still closing/.test(reason)) {
    return 'The last call is still closing. Try again in a moment.'
  }
  return 'Codex could not start voice. Check that Codex is up to date and signed in.'
}

/** One call: the client's media, on a Codex chat that does the work. */
export class VoiceCall {
  readonly photo = new LiveVoicePhoto(
    async (jpeg, signal) => (await this.turns?.sendPhoto(jpeg, signal)) ?? false
  )
  chat?: VoiceChat
  private turns?: ReturnType<typeof voiceChatTurns>
  private readonly captions = new VoiceCaptions()
  private readonly answer = Promise.withResolvers<string>()
  private readonly startedAt = performance.now()
  private voice?: { stop: () => void }
  private live = false
  private stopped = false
  private expiry = setTimeout(() => this.stop('host: start timed out'), START_TIMEOUT_MS)

  constructor(
    readonly sessionId: string,
    readonly callId: string,
    private readonly release: () => void
  ) {}

  /** Settles with the call's answer, or as soon as it is stopped or times out. */
  start(ctx: RpcContext, sdp: string): Promise<string> {
    // The caller may leave before this settles.
    this.answer.promise.catch(() => {})
    void this.connect(ctx, sdp)
    return this.answer.promise
  }

  private async connect(ctx: RpcContext, sdp: string): Promise<void> {
    try {
      const chat = await openVoiceChat(ctx, this.sessionId)
      if (this.stopped) {
        return
      }
      this.chat = chat
      this.turns = voiceChatTurns(ctx, chat)
      const woken = await chat.host.wake(chat.sessionId)
      if (!woken.ok) {
        throw new Error('Codex could not start in the voice chat.')
      }
      if (!this.stopped) {
        this.voice = chat.host.deps.adapter.startVoice?.({
          sessionId: chat.sessionId,
          sdp,
          model: LIVE_VOICE_MODEL,
          instructions: instructions(chat),
          emit: (event) => {
            if (event.type === 'answer') {
              this.live = true
              this.renew()
              this.answer.resolve(event.sdp)
            } else if (event.type === 'heard') {
              this.captions[event.final ? 'finish' : 'add'](event.role, event.text)
            } else {
              this.stop(event.reason)
            }
          }
        })
      }
    } catch (error) {
      this.answer.reject(error)
      this.stop(`host: ${error instanceof Error ? error.message : 'failed'}`)
    }
    if (this.stopped) {
      this.voice?.stop()
    }
  }

  async poll() {
    if (this.stopped || !this.live) {
      throw new Error('Voice is not connected.')
    }
    this.renew()
    const task = await this.turns?.work()
    return {
      transcripts: this.captions.list(),
      photo: this.photo.status,
      ...(task ? { task } : {})
    }
  }

  cancel = (id: string) => this.turns?.cancel(id)

  stop(reason: string): void {
    if (this.stopped) {
      return
    }
    this.stopped = true
    logVoiceCallEnd(reason, this.callId, this.startedAt)
    clearTimeout(this.expiry)
    this.release()
    this.voice?.stop()
    this.answer.reject(new Error(startFailure(reason)))
  }

  private renew(): void {
    clearTimeout(this.expiry)
    this.expiry = setTimeout(
      () => this.stop('host: caller stopped polling'),
      LIVE_VOICE_RECOVERY_MS + 5000
    )
  }
}
