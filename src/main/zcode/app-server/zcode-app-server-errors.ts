export const ZCODE_ERROR_SESSION_NOT_FOUND = -32004
export const ZCODE_ERROR_ACCOUNT_CONFIG_UNAVAILABLE = -32018
export const ZCODE_ERROR_METHOD_NOT_FOUND = -32601

export class ZcodeAppServerRequestError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown
  ) {
    super(message)
    this.name = 'ZcodeAppServerRequestError'
  }
}

export class ZcodeAppServerTimeoutError extends Error {
  constructor(
    readonly method: string,
    readonly timeoutMs: number
  ) {
    super(`zcode app-server request "${method}" timed out after ${timeoutMs}ms`)
    this.name = 'ZcodeAppServerTimeoutError'
  }
}

export class ZcodeAppServerExitError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly stderr: string,
    readonly processless: boolean,
    cause?: unknown
  ) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'ZcodeAppServerExitError'
  }
}

export function isZcodeRpcErrorCode(error: unknown, code: number): boolean {
  return error instanceof ZcodeAppServerRequestError && error.code === code
}

export function isZcodeSessionNotFound(error: unknown): boolean {
  return isZcodeRpcErrorCode(error, ZCODE_ERROR_SESSION_NOT_FOUND)
}

export function isZcodeAccountConfigUnavailable(error: unknown): boolean {
  return (
    isZcodeRpcErrorCode(error, ZCODE_ERROR_ACCOUNT_CONFIG_UNAVAILABLE) ||
    isZcodeRpcErrorCode(error, ZCODE_ERROR_METHOD_NOT_FOUND)
  )
}
