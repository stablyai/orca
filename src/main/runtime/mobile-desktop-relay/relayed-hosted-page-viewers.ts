// A device's screencast of a page this desktop renders for a server, served here by the relay after
// it checked the page is hosted for that server (hosted-browser-page-route). Only such a device is
// the page's owning client, so only it is asked the page's window prompts (browser-page-prompts).
const HELD_MS = 60_000
const MAX_ENTRIES = 256
const relayedViewers = new Map<string, number>()

const key = (pairedDeviceId: string, browserPageId: string): string =>
  `${pairedDeviceId}\0${browserPageId}`

export function noteRelayedHostedPageViewer(
  pairedDeviceId: string,
  browserPageId: string,
  now = Date.now()
): void {
  for (const [entry, expiry] of relayedViewers) {
    if (expiry <= now || relayedViewers.size >= MAX_ENTRIES) {
      relayedViewers.delete(entry)
    }
  }
  relayedViewers.set(key(pairedDeviceId, browserPageId), now + HELD_MS)
}

export function isRelayedHostedPageViewer(
  pairedDeviceId: string,
  browserPageId: string,
  now = Date.now()
): boolean {
  return (relayedViewers.get(key(pairedDeviceId, browserPageId)) ?? 0) > now
}
