import type { SpeechAudioPortMessage } from '#shared/speech/speech-types'

type Feed = Extract<SpeechAudioPortMessage, { type: 'feed' }>

// Input positions are absolute until the single move to CPU, which starts counting from zero.
export class SpeechReplay {
  readonly feeds: Feed[] = []
  private sent = 0
  private decoded = 0
  private behind = false

  constructor(
    readonly generation: string,
    private readonly stallSeconds: number,
    private readonly report: (generation: string, decoded: number) => void
  ) {}

  append(feed: Feed): void {
    this.feeds.push(feed)
    this.sent += feed.samples.length
    this.checkStall()
  }

  checkStall(): void {
    const first = this.feeds[0]
    if (!this.behind && first && this.sent - this.decoded > first.sampleRate * this.stallSeconds) {
      this.behind = true
      this.report(this.generation, this.decoded)
    }
  }

  trim(position: number): boolean {
    if (!Number.isSafeInteger(position) || position < this.decoded || position > this.sent) {
      return false
    }
    let drop = position - this.decoded
    if (drop > 0) {
      this.behind = false
      this.decoded = position
    }
    while (drop > 0) {
      const first = this.feeds[0]
      if (drop < first.samples.length) {
        first.samples = first.samples.subarray(drop)
        break
      }
      drop -= first.samples.length
      this.feeds.shift()
    }
    return true
  }
}
