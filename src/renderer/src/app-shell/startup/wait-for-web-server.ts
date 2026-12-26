import { isWebClientLocation } from '../platform/web-client-location'

const CHECK_INTERVAL_MS = 3_000
// A slow answer is still an answer. A stopped server refuses at once, so this only bounds a silent one.
const CHECK_TIMEOUT_MS = 30_000

let pendingReturn: Promise<void> | null = null

async function serverAnswers(): Promise<boolean> {
  try {
    // Not href: fetch rejects a URL that carries user:password@.
    const response = await fetch(window.location.origin + window.location.pathname, {
      method: 'HEAD',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS)
    })
    // Only a proxy's bad-gateway errors mean down. Waiting on any other answer, such as a sign-in, could never end.
    return response.status < 502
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
