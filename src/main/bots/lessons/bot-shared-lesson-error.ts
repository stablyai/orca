type BotSharedLessonErrorCode = 'forbidden' | 'not_found' | 'invalid_argument' | 'conflict'

export class BotSharedLessonError extends Error {
  constructor(
    readonly code: BotSharedLessonErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'BotSharedLessonError'
  }
}
