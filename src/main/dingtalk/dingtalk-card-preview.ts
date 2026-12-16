import { setTimeout as delay } from 'node:timers/promises'
import type { DingTalkOpenApi } from './dingtalk-open-api'

export const DINGTALK_CARD_BYTES = 8_000

export class DingTalkCardPreview {
  private timer?: ReturnType<typeof setTimeout>
  private halted = false
  private text = ''
  work: Promise<void>

  constructor(
    private readonly api: DingTalkOpenApi,
    private readonly outTrackId: string,
    create: () => Promise<void>,
    private readonly read: () => string
  ) {
    this.work = create()
      .then(() => delay(600, undefined, { ref: false }))
      .then(() => this.schedule())
      .catch(() => undefined)
  }

  stop(): void {
    this.halted = true
    clearTimeout(this.timer)
  }

  private schedule(): void {
    if (this.halted) {
      return
    }
    this.timer = setTimeout(() => {
      this.work = this.update()
        .catch(() => undefined)
        .then(() => this.schedule())
    }, 1_000).unref()
  }

  private async update(): Promise<void> {
    const text = this.read()
    if (!text || this.text === text || Buffer.byteLength(text) > DINGTALK_CARD_BYTES) {
      return
    }
    if (!this.text) {
      await this.api.updateCard(this.outTrackId, text, 'stream')
    }
    await this.api.streamCard(this.outTrackId, text, false)
    this.text = text
  }
}
