import { atom, Card, plugin, read, set, Text } from 'orca'

const POLL_MS = 2000
const NAMES: Record<string, string> = { postgres: 'Postgres', mcp: 'MCP server' }

const offline = atom<string[]>([])

// One poll per frame: every view shares the host's request budget.
const reloads: (() => Promise<void>)[] = []
let watching = false

/** Call from `setup`; `reload` runs when a connection comes back. */
export function watchOutage(reload?: () => Promise<void>): void {
  if (reload) {
    reloads.push(reload)
  }
  if (watching) {
    return
  }
  watching = true
  async function check(): Promise<void> {
    try {
      const next = (await plugin.request('outage', null)).offline
      const recovered = read(offline).some((name) => !next.includes(name))
      set(offline, next)
      if (recovered) {
        await Promise.all(reloads.map((each) => each()))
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
      <Text tone="warning">{`● Reconnecting... ${names.join(', ')} offline.`}</Text>
    </Card>
  ) : null
}

declare module 'orca' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- declaration merging needs an interface
  interface PluginRequests {
    outage: { input: null; output: { offline: string[] } }
  }
}
