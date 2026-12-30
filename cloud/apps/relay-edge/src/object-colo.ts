// The colo the calling object runs in. The runtime does not say, but a request it makes leaves from
// there and this endpoint names the colo it arrived at. '' when it cannot tell; never throws.
const TRACE_URL = 'https://cloudflare.com/cdn-cgi/trace'
const TRACE_TIMEOUT_MS = 2_000

export async function objectColo(): Promise<string> {
  try {
    const response = await fetch(TRACE_URL, { signal: AbortSignal.timeout(TRACE_TIMEOUT_MS) })
    return /^colo=([A-Z]{3})$/m.exec(await response.text())?.[1] ?? ''
  } catch {
    return ''
  }
}
