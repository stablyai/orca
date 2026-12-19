import { createReconnectMonitor } from './quibo-core.mjs'
import { sampleMode } from './sample-mode.mjs'

const CONNECTIONS = new Set(['postgres', 'mcp'])

function summarize({ project, components, error }) {
  if (error) {
    return { tone: 'warning', detail: error }
  }
  if (!project) {
    return { tone: 'neutral', detail: 'no project selected' }
  }
  if (components.length === 0) {
    return { tone: 'neutral', detail: `${project} has nothing to check` }
  }
  const states = new Set(components.map((entry) => entry.status))
  const tone = states.has('down') ? 'danger' : states.has('degraded') ? 'warning' : 'success'
  const parts = components.map((entry) => `${entry.component} ${entry.status}`)
  return { tone, detail: [project, ...parts].join(' · ') }
}

function offlineConnections(result) {
  return (result?.components ?? [])
    .filter((entry) => CONNECTIONS.has(entry.component) && entry.status === 'down')
    .map((entry) => entry.component)
}

/**
 * Keeps the `health` status bar item and the panels' offline banner current.
 * @param {import('orca/worker').OrcaWorker} orca
 */
export function startHealthStatus(orca, health) {
  const monitor = createReconnectMonitor({
    // Sample mode never touches a real database.
    probe: async () => ((await sampleMode(orca)) ? null : health()),
    offline: offlineConnections,
    onResult: async (result) => {
      if (!orca.host?.has('statusBar.update')) {
        return
      }
      const { tone, detail } = result
        ? summarize(result)
        : { tone: 'neutral', detail: 'sample data, nothing is probed' }
      const tooltip = `Engine health: ${detail}`.slice(0, 256)
      // A refused or failed update is retried on the next probe.
      await orca.host.call('statusBar.update', { id: 'health', tone, tooltip })
    }
  })
  orca.panels.handle('outage', async () => ({
    offline: (await sampleMode(orca)) ? [] : monitor.offline()
  }))
  void monitor.check()
  return monitor
}
