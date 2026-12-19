import { atom, Card, plugin, read, set, Text } from 'orca'

const POLL_MS = 2000
const NAMES: Record<string, string> = { postgres: 'Postgres', mcp: 'MCP server' }

const offline = atom<string[]>([])

/** Call from `setup`; `reload` runs when a connection comes back. */
export function watchOutage(reload?: () => Promise<void>): void {
  async function check(): Promise<void> {
    try {
      const next = (await plugin.request('outage', null)).offline
      const recovered = read(offline).some((name) => !next.includes(name))
      set(offline, next)
      if (recovered) {
        await reload?.()
      }
    } catch {
      // The panel's own requests report a silent worker.
    }
  }
  void check()
  setInterval(() => void check(), POLL_MS)
}

export function OutageBanner() {
  const names = read(offline).map((name) => NAMES[name] ?? name)
  return names.length > 0 ? (
    <Card>
      <Text tone="warning">{`● Offline: ${names.join(', ')}. Reconnecting automatically.`}</Text>
    </Card>
  ) : null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    outage: { input: null; output: { offline: string[] } }
  }
}
