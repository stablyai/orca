export type EngineErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'stale-version'
  | 'claim-lost'
  | 'invalid'
  | 'update-required'
  | 'offline'

export class EngineError extends Error {
  constructor(
    readonly code: EngineErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'EngineError'
  }
}
