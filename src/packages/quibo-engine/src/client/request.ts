import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../api/protocol'
import { EngineError, type ClientOptions, type EngineErrorCode } from '../contracts'

const TOKEN_REJECTED =
  'The engine rejected this token. Put a valid one in the token file (issue one on the engine computer: quibo-engine token issue <machine>).'

type Reply = {
  result?: unknown
  protocol?: unknown
  actor?: unknown
  engine?: unknown
  error?: { code: EngineErrorCode; message: string }
}

const isReply = (value: unknown): value is Reply => typeof value === 'object' && value !== null

export function requestHeaders(options: ClientOptions): Record<string, string> {
  return {
    authorization: `Bearer ${options.token}`,
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    'user-agent': `quibo/${options.version}`
  }
}

/** A reply from the engine itself, whose message says what is wrong. */
export class EngineRefusal extends EngineError {}

export function refusal(code: EngineErrorCode, message: string): EngineError {
  return new EngineRefusal(code, code === 'unauthorized' ? TOKEN_REJECTED : message)
}

/** Sends once; the engine's refusals keep their code, anything else is 'offline'. */
export async function request(
  options: ClientOptions,
  path: string,
  timeoutMs: number,
  call?: { method: string; args: unknown[] }
): Promise<Reply> {
  let ok: boolean
  let body: unknown
  try {
    const response = await fetch(new URL(path, options.url), {
      method: call ? 'POST' : 'GET',
      headers: requestHeaders(options),
      body: call ? JSON.stringify(call) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    })
    ok = response.ok
    body = await response.json()
  } catch {
    throw new EngineError('offline', 'The engine did not answer')
  }
  if (isReply(body)) {
    if (ok) {
      return body
    }
    if (body.error) {
      throw refusal(body.error.code, body.error.message)
    }
  }
  throw new EngineError('offline', 'The engine did not answer')
}
