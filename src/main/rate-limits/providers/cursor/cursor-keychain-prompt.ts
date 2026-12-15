export class CursorKeychainPrompt {
  static sequence = 0
  readonly sequence = CursorKeychainPrompt.sequence
  readonly deadline = performance.now() + 30_000
  constructor(readonly signal: AbortSignal) {}
}
