import { isEngineError } from './engine.mjs'
import { describeConnection, readConnectedMachine } from './engine-connection-details.mjs'
import { compareEngineBuild } from './quibo-engine-client.mjs'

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

/** This app's build, as the desktop app hands it to plugin workers. */
export function appBuildFromEnv(env = process.env) {
  return {
    version: env.ORCA_APP_VERSION || undefined,
    commit: env.ORCA_BUILD_COMMIT || undefined,
    commitTime: env.ORCA_BUILD_COMMIT_TIME || undefined,
    packaged: env.ORCA_APP_PACKAGED !== '0'
  }
}

/** e.g. "Engine build 1.4.214 0123456789ab (built 2026-12-21T09:00:00Z)"; '' when unknown. */
export function describeEngineBuild(build) {
  if (!build) {
    return ''
  }
  const parts = [build.version, build.commit?.slice(0, 12)].filter(Boolean)
  return `Engine build ${parts.join(' ') || 'unknown'}${build.builtAt ? ` (built ${build.builtAt})` : ''}`
}

/** Hover and click text; a stale-engine warning leads so the 256-character cap never cuts it. */
export function engineTooltip({ view, problem, details, build, drift }) {
  const warning = drift?.kind === 'older' || drift?.kind === 'differs' ? drift.message : ''
  return [warning, details, describeEngineBuild(build), problem || view?.tooltip]
    .filter(Boolean)
    .concat(`${WAITING_TO_SYNC} changes waiting to sync`)
    .join(' · ')
    .slice(0, 256)
}

/**
 * The Engine's own item and the legacy `health` item both say "Engine": only one may show.
 * @param {{ configured: boolean, view?: { label: string, tone: string, tooltip: string }, problem: string, details?: string, build?: object | null, drift?: { kind: string, message?: string } }} input
 */
export function engineStatusPatches({ configured, view, problem, details, build, drift }) {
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
  const stale = drift?.kind === 'older' || drift?.kind === 'differs'
  return [
    health,
    {
      id: 'engine-connection',
      visible: true,
      text: `● Mac mini · ${view.label}${stale ? ' · Engine outdated' : ''} · ${WAITING_TO_SYNC} to sync`,
      tone: stale && view.tone === 'success' ? 'warning' : view.tone,
      tooltip: engineTooltip({ view, problem, details, build, drift })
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
  let build = null
  const app = appBuildFromEnv()
  let reason = () => ''
  let tooltip = ''

  async function paint() {
    const configured = await engine.configured()
    const view = VIEWS[state]
    const org = configured ? await engine.active() : null
    const details = describeConnection({ url: org?.engineUrl ?? '', machine })
    const drift = compareEngineBuild(build, app)
    tooltip = engineTooltip({ view, problem, details, build, drift })
    for (const patch of engineStatusPatches({ configured, view, problem, details, build, drift })) {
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
      // Engines before Q-384 answer null.
      build = client && state === 'online' ? await client.build?.().catch(() => null) ?? null : null
    } catch (error) {
      state = 'offline'
      problem = isEngineError(error) ? error.message : ''
      machine = null
      build = null
    }
    repaint()
  }

  // The previous org's answer must not show for the next one.
  engine.onSwitch?.(() => {
    state = null
    problem = ''
    machine = null
    build = null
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
