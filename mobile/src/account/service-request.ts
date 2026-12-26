const REQUEST_TIMEOUT_MS = 15_000

/** `status` null: no answer came, so the service may or may not have acted. */
export type ServiceAnswer = { status: number | null; body?: unknown; date?: string | null }

/** One request to Orca Cloud: a POST with a body, or a GET. Never logs, as each address and body can hold a secret. */
export async function askService(
  url: string,
  options: { body?: object; accessToken?: string; timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<ServiceAnswer> {
  const { body, accessToken, timeoutMs = REQUEST_TIMEOUT_MS, signal } = options
  if (signal?.aborted) {
    return { status: null }
  }
  // Hermes has no AbortSignal.timeout or any.
  const abort = new AbortController()
  const stop = () => abort.abort()
  const timer = setTimeout(stop, timeoutMs)
  signal?.addEventListener('abort', stop)
  try {
    const response = await fetch(url, {
      credentials: 'omit',
      // Another address must never get what is sent here.
      redirect: 'error',
      headers: {
        ...(accessToken && { authorization: `Bearer ${accessToken}` }),
        ...(body && { 'content-type': 'application/json' })
      },
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      signal: abort.signal
    })
    // Only a page in between, like a Wi-Fi login, answers in HTML; the service was not reached.
    if (response.headers.get('content-type')?.includes('text/html')) {
      return { status: null }
    }
    const date = response.headers.get('date')
    return { status: response.status, body: await response.json().catch(() => undefined), date }
  } catch {
    return { status: null }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', stop)
  }
}
