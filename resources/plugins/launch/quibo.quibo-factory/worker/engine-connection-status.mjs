import { isEngineError } from './engine.mjs'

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
  let reason = () => ''

  async function paint() {
    const configured = await engine.configured()
    const view = VIEWS[state]
    if (configured && !view) {
      return
    }
    const patch = configured
      ? {
          visible: true,
          text: `● Mac mini · ${view.label} · ${WAITING_TO_SYNC} to sync`,
          tone: view.tone,
          tooltip: `${problem || view.tooltip} · ${WAITING_TO_SYNC} changes waiting to sync`.slice(
            0,
            256
          )
        }
      : { visible: false }
    await orca.host.call('statusBar.update', { id: 'engine-connection', ...patch })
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
    } catch (error) {
      state = 'offline'
      problem = isEngineError(error) ? error.message : ''
    }
    repaint()
  }

  // The previous org's answer must not show for the next one.
  engine.onSwitch?.(() => {
    state = null
    problem = ''
    void orca.host
      .call('statusBar.update', { id: 'engine-connection', visible: false })
      .catch(() => {})
      .then(check)
  })

  setInterval(() => void check(), CHECK_MS).unref?.()
  void check()
}
