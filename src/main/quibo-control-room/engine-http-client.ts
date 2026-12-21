const PROTOCOL_VERSION = '1'
const DEFAULT_TIMEOUT_MS = 6_000

export type EngineConnectInfo = {
  protocol: number
  schemaVersion: number
  actor: {
    kind: string
    id?: string
    name?: string
  }
}

export class EngineClientError extends Error {
  override name = 'EngineClientError'
}

function buildHeaders(token: string): Record<string, string> {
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
    headers: buildHeaders(token),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (response.status === 401 || response.status === 403) {
    throw new EngineClientError('This organisation engine rejected the saved credentials.')
  }
  if (!response.ok) {
    throw new EngineClientError('The organisation engine did not respond as expected.')
  }
  return (await response.json()) as EngineConnectInfo
}

export async function engineRpc<TResult>(
  baseUrl: string,
  token: string,
  method: string,
  args: unknown[] = [],
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<TResult> {
  const url = `${baseUrl.replace(/\/+$/, '')}/rpc`
  const response = await fetch(url, {
    method: 'POST',
    headers: buildHeaders(token),
    body: JSON.stringify({ method, args }),
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (response.status === 401 || response.status === 403) {
    throw new EngineClientError('This organisation engine rejected the saved credentials.')
  }
  const payload = (await response.json().catch(() => null)) as {
    result?: TResult
    error?: { code?: string; message?: string }
  } | null
  if (!response.ok || payload?.error) {
    throw new EngineClientError(
      payload?.error?.message || 'The organisation engine could not complete that request.'
    )
  }
  return payload?.result as TResult
}
