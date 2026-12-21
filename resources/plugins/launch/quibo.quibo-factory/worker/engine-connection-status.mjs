import { isEngineError } from './engine.mjs'
import { describeConnection, readConnectedMachine } from './engine-connection-details.mjs'

const CHECK_MS = 15_000

const VIEWS = {
  online: {
    label: 'Connected',
    tone: 'success',
    tooltip: 'Connected to the engine'
  },
  offline: {
    label: 'Offline',
    tone: 'danger',
    tooltip: 'Offline: nothing can be changed or launched'
  },
  unauthorized: {
    label: 'Token rejected',
    tone: 'danger',
    tooltip: 'The engine rejected this token'
  },
  'update-required': {
    label: 'Update needed',
    tone: 'warning',
    tooltip: 'This app and the engine differ: update Quibo'
  }
}

/** The MacBook keeps no database before phase 3, so nothing can be waiting. */
const WAITING_TO_SYNC = 0

/**
 * The Engine's own item and the legacy `health` item both say "Engine": only one may show.
 * @param {{ configured: boolean, view?: { label: string, tone: string, tooltip: string }, problem: string, details?: string }} input
 */
export function engineStatusPatches({ configured, view, problem, details }) {
  if (!configured) {
    return [
      { id: 'engine-connection', visible: false },
      { id: 'health', visible: true }
    ]
  }
  const health = { id: 'health', visible: false }
  if (!view) {
    return [health]
  }
  return [
    health,
    {
      id: 'engine-connection',
      visible: true,
      text: `● Mac mini · ${view.label} · ${WAITING_TO_SYNC} to sync`,
      tone: view.tone,
      tooltip: `${details ? `${details} · ` : ''}${problem || view.tooltip} · ${WAITING_TO_SYNC} changes waiting to sync`.slice(0, 256)
    }
  ]
}

/**
 * Keeps the `engine-connection` status bar item current; hidden with no engine configured.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function startEngineConnectionStatus(orca, engine) {
  if (!orca.host?.has('statusBar.update')) {
    return
  }
  let state = null
  let problem = ''
  let machine = null
  let reason = () => ''
  let tooltip = ''

  async function paint() {
    const configured = await engine.configured()
    const view = VIEWS[state]
    const org = configured ? await engine.active() : null
    const details = describeConnection({ url: org?.engineUrl ?? '', machine })
    tooltip = `${details} · ${problem || view?.tooltip} · ${WAITING_TO_SYNC} changes waiting to sync`.slice(
      0,
      256
    )
    for (const patch of engineStatusPatches({ configured, view, problem, details })) {
      await orca.host.call('statusBar.update', patch)
    }
  }

  // A refused update is retried on the next check.
  const repaint = () => void paint().catch(() => {})

  engine.onState((next) => {
    // Every retry passes through `connecting`; keeping the last answer avoids flicker.
    if (next !== 'connecting') {
      state = next
      problem = reason()
      repaint()
    }
  })

  // Also picks up a changed engine URL or token file.
  async function check() {
    try {
      const client = await engine.client()
      reason = () => client?.problem() ?? ''
      const next = client?.state()
      state = !next || next === 'connecting' ? state : next
      problem = client?.problem() ?? ''
      machine = client && state === 'online' ? await readConnectedMachine(client).catch(() => null) : null
    } catch (error) {
      state = 'offline'
      problem = isEngineError(error) ? error.message : ''
      machine = null
    }
    repaint()
  }

  // The previous org's answer must not show for the next one.
  engine.onSwitch?.(() => {
    state = null
    problem = ''
    machine = null
    void orca.host
      .call('statusBar.update', { id: 'engine-connection', visible: false })
      .catch(() => {})
      .then(check)
  })

  orca.commands.register('show-engine-connection', async () => {
    if (!orca.host?.has('notifications.show') || !tooltip) {
      return
    }
    await orca.host
      .call('notifications.show', { title: 'Engine connection', body: tooltip })
      .catch(() => {})
  })

  setInterval(() => void check(), CHECK_MS).unref?.()
  void check()
}
