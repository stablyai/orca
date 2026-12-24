import { randomUUID } from 'node:crypto'
import type { PhotoStatus } from '../../../shared/agent-session/live-voice-frame'
import { checkVoicePhoto } from './live-voice-jpeg'

/** One photo at a time, each with a single-use token, sent to the chat as soon as it is taken. */
export class LiveVoicePhoto {
  private token: string = randomUUID()
  private last?: { id: string; phase: 'sending' | 'sent' | 'failed' | 'stopped' }

  private sending?: AbortController

  constructor(private readonly send: (jpeg: string, cancelled: AbortSignal) => Promise<boolean>) {}

  get status(): PhotoStatus {
    return { token: this.token, ...this.last }
  }

  share(token: string, image: string) {
    if (this.last?.phase === 'sending' || this.token !== token) {
      throw new Error('Voice photo expired')
    }
    const jpeg = checkVoicePhoto(image)
    this.token = randomUUID()
    this.last = { id: token, phase: 'sending' }
    this.sending = new AbortController()
    void this.send(jpeg, this.sending.signal)
      .catch(() => false)
      .then((sent) => this.finish(token, sent ? 'sent' : 'failed'))
  }

  cancel(id: string) {
    if (this.token === id) {
      this.token = randomUUID()
    }
    if (this.last?.id === id) {
      this.sending?.abort()
    }
    this.finish(id, 'stopped')
  }

  private finish(id: string, phase: 'sent' | 'failed' | 'stopped') {
    if (this.last?.id === id && this.last.phase === 'sending') {
      this.last = { id, phase }
    }
  }
}
