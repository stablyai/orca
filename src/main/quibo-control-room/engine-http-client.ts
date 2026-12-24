import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { EngineConnectInfoSchema, type EngineConnectInfo } from './engine-records'

const PROTOCOL_VERSION = '1'
const DEFAULT_TIMEOUT_MS = 6_000

const EngineReplySchema = lazyZodSchema(() =>
  z.object({ result: z.unknown().optional(), error: z.unknown().optional() }).catch({})
)
const EngineReplyErrorSchema = lazyZodSchema(() =>
  z.object({ message: z.string(), code: z.string().optional().catch(undefined) })
)

export class EngineClientError extends Error {
  override name = 'EngineClientError'

  constructor(
    message: string,
    readonly code?: string
  ) {
    super(message)
  }
}

export function engineHeaders(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    'x-quibo-protocol': PROTOCOL_VERSION
  }
}

export async function engineConnect(
  baseUrl: string,
  token: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<EngineConnectInfo> {
  const url = `${baseUrl.replace(/\/+$/, '')}/connect`
  const response = await fetch(url, {
    method: 'GET',
    headers: engineHeaders(token),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (response.status === 401 || response.status === 403) {
    throw new EngineClientError('This organisation engine rejected the saved credentials.')
  }
  if (!response.ok) {
    throw new EngineClientError('The organisation engine did not respond as expected.')
  }
  return EngineConnectInfoSchema.parse(await response.json())
}

export async function engineRpc<TResult>(
  baseUrl: string,
  token: string,
  method: string,
  resultSchema: z.ZodType<TResult>,
  args: unknown[] = [],
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<TResult> {
  const url = `${baseUrl.replace(/\/+$/, '')}/rpc`
  const response = await fetch(url, {
    method: 'POST',
    headers: engineHeaders(token),
    body: JSON.stringify({ method, args }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (response.status === 401 || response.status === 403) {
    throw new EngineClientError('This organisation engine rejected the saved credentials.')
  }
  const reply = EngineReplySchema.parse(await response.json().catch(() => null))
  if (!response.ok || reply.error) {
    const failure = EngineReplyErrorSchema.safeParse(reply.error).data
    throw new EngineClientError(
      failure?.message || 'The organisation engine could not complete that request.',
      failure?.code
    )
  }
  return resultSchema.parse(reply.result)
}
