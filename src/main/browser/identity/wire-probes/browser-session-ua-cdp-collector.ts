import { cancelUnreadResponseBody } from '../../../lib/unread-response-body'

export async function waitForBrowserCdpEndpoint(port: number): Promise<void> {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/version`)
      // Cancel the unused body to avoid Electron crashes (orca#8695).
      await cancelUnreadResponseBody(targets)
      if (targets.ok) {
        return
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('browser_cdp_endpoint_timeout')
}
