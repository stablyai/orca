import { sampleMode } from './sample-mode.mjs'

const INTERVAL_MS = 15_000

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

/** Keeps the `health` status bar item current. */
export function startHealthStatus(orca, health) {
  if (!orca.host?.has('statusBar.update')) {
    return
  }
  async function refresh() {
    try {
      // Sample mode never touches a real database.
      const { tone, detail } = (await sampleMode(orca))
        ? { tone: 'neutral', detail: 'sample data, nothing is probed' }
        : summarize(await health())
      const tooltip = `Engine health: ${detail}`.slice(0, 256)
      await orca.host.call('statusBar.update', { id: 'health', tone, tooltip })
    } catch {
      // A refused or failed update is retried on the next tick.
    }
    // Rescheduled after completion so slow probes never overlap.
    setTimeout(refresh, INTERVAL_MS).unref?.()
  }
  void refresh()
}
