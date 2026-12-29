export class CursorKeychainPrompt {
  static sequence = 0
  readonly sequence = CursorKeychainPrompt.sequence
  constructor(readonly signal: AbortSignal) {}
}
