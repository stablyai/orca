import { isWebClientLocation } from '../platform/web-client-location'

const CHECK_INTERVAL_MS = 3_000
const CHECK_TIMEOUT_MS = 5_000

let pendingReturn: Promise<void> | null = null

async function serverAnswers(): Promise<boolean> {
  try {
    const response = await fetch(window.location.href, {
      method: 'HEAD',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
    })
    // A redirect is a sign-in page in front of the server, and a reload takes the user there.
    return response.ok || response.type === 'opaqueredirect'
  } catch {
    return false
  }
}

async function untilServerAnswers(): Promise<void> {
  do {
    await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS))
  } while (!(await serverAnswers()))
  pendingReturn = null
}

/** Orca Web gets its page and chunks from the server. If that is down, waits for it and returns true. */
export async function waitForWebServer(): Promise<boolean> {
  if (!isWebClientLocation() || (!pendingReturn && (await serverAnswers()))) {
    return false
  }
  pendingReturn ??= untilServerAnswers()
  await pendingReturn
  return true
}
