export type CloudDictationSession = {
  feedAudio(samples: Float32Array, sampleRate: number): boolean
  finish(): Promise<string | void>
  cancel(): void
}
