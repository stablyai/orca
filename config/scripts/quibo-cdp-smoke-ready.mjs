export const POLL_MS = 100

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Resolves to null when `check` stops reporting something pending, or to a timeout message.
export async function waitUntilReady(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  let pending = 'no answer'
  while (Date.now() < deadline) {
    let timer
    const expired = new Promise((resolve) => {
      timer = setTimeout(() => resolve(pending), deadline - Date.now())
    })
    try {
      pending = await Promise.race([check(), expired])
    } catch (error) {
      // A reload during a cold start destroys the page context mid-check.
      pending = error.message
    } finally {
      clearTimeout(timer)
    }
    if (pending === null) {
      return null
    }
    await sleep(POLL_MS)
  }
  return `not ready after ${timeoutMs} ms: ${pending}`
}
