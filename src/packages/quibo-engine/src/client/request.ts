import { PROTOCOL_HEADER, PROTOCOL_VERSION } from '../api/protocol'
import { EngineError, type ClientOptions, type EngineErrorCode } from '../contracts'

type Reply = { result?: unknown; error?: { code: EngineErrorCode; message: string } }

export function requestHeaders(options: ClientOptions): Record<string, string> {
  return {
    authorization: `Bearer ${options.token}`,
    [PROTOCOL_HEADER]: String(PROTOCOL_VERSION),
    'user-agent': `quibo/${options.version}`
  }
}

/** Sends once; the engine's refusals keep their code, anything else is 'offline'. */
export async function request<T>(
  options: ClientOptions,
  path: string,
  timeoutMs: number,
  call?: { method: string; args: unknown[] }
): Promise<T> {
  let ok: boolean
  let body: Reply
  try {
    const response = await fetch(new URL(path, options.url), {
      method: call ? 'POST' : 'GET',
      headers: requestHeaders(options),
      body: call ? JSON.stringify(call) : undefined,
      signal: AbortSignal.timeout(timeoutMs)
    })
    ok = response.ok
    body = (await response.json()) as Reply
  } catch {
    throw new EngineError('offline', 'The engine did not answer')
  }
  if (!ok) {
    throw body.error
      ? new EngineError(body.error.code, body.error.message)
      : new EngineError('offline', 'The engine did not answer')
  }
  return body as T
}
