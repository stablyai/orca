import { createArchitectInbox, findArchitect } from './architect.mjs'
import { createContextMeter } from './context-meter.mjs'
import { factoryHost } from './factory-host.mjs'
import { createOrphanReaper } from './reaper.mjs'
import { createWorkerActions } from './worker-actions.mjs'
import {
  buildWorkerList,
  contextThresholds,
  createContextReader,
  createFixtureContextReader,
  createIdleTracker,
  engineTicketSlug,
  HostError,
  isListedWorker,
  MAX_WORKERS
} from './quibo-herdr.mjs'
import { isFixtureMode } from './quibo-core.mjs'

/**
 * The active org's scope (its Engine tickets and project folders) and its cap.
 * @param {Pick<ReturnType<typeof import('./engine.mjs').createEngineSource>, 'active' | 'client'>} [engine]
 */
async function engineScope(engine) {
  const org = engine ? await engine.active() : null
  if (!org) {
    return { scope: { engineTickets: new Set(), projectFolders: [] }, max: MAX_WORKERS, capSet: false }
  }
  // An unreachable engine leaves its agents unattributed rather than failing the list.
  const client = await engine.client().catch(() => null)
  const [tickets, projects] = client
    ? await Promise.all([
        client.tickets.list().catch(() => []),
        client.members.projects().catch(() => [])
      ])
    : [[], []]
  return {
    scope: {
      engineTickets: new Set(tickets.map(engineTicketSlug)),
      projectFolders: projects.map((project) => project.folder).filter(Boolean)
    },
    max: org.maxConcurrent ?? MAX_WORKERS,
    capSet: org.maxConcurrent !== undefined
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerWorkerHandlers(orca, selectedProject, engine) {
  const architectInbox = createArchitectInbox(orca, selectedProject)
  const fixtures = isFixtureMode()
  const read = fixtures ? createFixtureContextReader() : createContextReader()
  const contextMeter = createContextMeter(read)
  const idleTracker = createIdleTracker({ activityAt: read.activityAt })

  const actions = createWorkerActions(orca)
  const reaper = createOrphanReaper(orca, selectedProject)

  orca.panels.handle('workers', async () => {
    const inbox = await architectInbox()
    const audit = await actions.recent()
    const { scope, max, capSet } = fixtures ? await engineScope() : await engineScope(engine)
    try {
      const agents = await (await factoryHost(orca)).agents()
      const found = findArchitect(agents)
      const architect = { agent: found && { name: found.name, status: found.status }, ...inbox }
      const list = buildWorkerList(agents, { max, ...scope })
      // Every worker, so the over-limit banner also covers those past the list cap.
      const workers = agents.filter((agent) => isListedWorker(agent, scope))
      const panes = workers.map((agent) => agent.paneId)
      const limits = contextThresholds(
        await orca.settings.get('contextWarnTokens'),
        await orca.settings.get('contextHandoffTokens')
      )
      const context = await contextMeter.rows(agents, new Set([...panes, found?.paneId]), limits)
      const shownArchitect = { ...architect, paneId: found?.paneId ?? null }
      const idle = await idleTracker.idleWorkers(agents)
      const state = await actions.state(agents)
      const stale = await reaper.suggest(agents)
      const shown = { list, architect: shownArchitect, context, idle, stale, ...state, audit }
      return { ...shown, max, capSet, error: null }
    } catch (error) {
      const message = error instanceof HostError ? error.message : 'Cannot read agents'
      const offline = { agent: null, paneId: null, ...inbox }
      const empty = { list: null, context: {}, idle: [], stale: [], targets: {}, paused: [], audit }
      return { ...empty, max, capSet, architect: offline, error: message }
    }
  })

  // The target is looked up here, so a panel cannot focus an arbitrary pane.
  orca.panels.handle('focusArchitect', async () => {
    try {
      const adapter = await factoryHost(orca)
      const found = findArchitect(await adapter.agents())
      if (!found) {
        return { error: 'No architect pane is running' }
      }
      await adapter.focus(found.paneId)
      return { error: null }
    } catch (error) {
      return { error: error instanceof HostError ? error.message : 'Cannot focus the pane' }
    }
  })

  // The panel passes a name, never a pane.
  orca.panels.handle('focusAgent', async (input) => {
    try {
      const adapter = await factoryHost(orca)
      const found = (await adapter.agents()).find(
        (agent) => agent.alive && agent.name === input?.name
      )
      if (!found) {
        return { error: `No running pane is named ${String(input?.name ?? '')}` }
      }
      await adapter.focus(found.paneId)
      return { error: null }
    } catch (error) {
      return { error: error instanceof HostError ? error.message : 'Cannot focus the pane' }
    }
  })

  // The host checks the name and the grant; only the host decides which pane it is.
  orca.panels.handle('openChat', async (input) => {
    if (!orca.host?.has('factory.openWorkerChat')) {
      return { error: 'This version of Quibo has no worker chat' }
    }
    try {
      const session = String((await orca.settings.get('herdrSession')) ?? '').trim()
      await orca.host.call('factory.openWorkerChat', {
        name: String(input?.name ?? ''),
        ...(session ? { herdrSession: session } : {})
      })
      return { error: null }
    } catch (error) {
      return { error: error instanceof Error ? error.message : 'Cannot open the chat' }
    }
  })

  // Only a click in the panel reaches this; the live agents are checked again here.
  orca.panels.handle('compact', async (input) => {
    try {
      return await contextMeter.compact(await factoryHost(orca), input)
    } catch (error) {
      return { error: error instanceof HostError ? error.message : 'Cannot send compact' }
    }
  })

  // Only a confirm button reaches this; the live agent is checked again before acting.
  orca.panels.handle('workerAction', async (input) => {
    try {
      return await actions.run(await factoryHost(orca), input)
    } catch (error) {
      return { error: error instanceof HostError ? error.message : 'Cannot run that action' }
    }
  })

  // Only the confirm button reaches this; each target is checked again before it closes.
  orca.panels.handle('closeIdle', async (targets) => {
    try {
      return { ...(await idleTracker.closeIdle(await factoryHost(orca), targets)), error: null }
    } catch (error) {
      const message = error instanceof HostError ? error.message : 'Cannot close idle workers'
      return { closed: [], skipped: [], error: message }
    }
  })

  // Only the confirm button reaches this; the session and its ticket are read again before each close.
  orca.panels.handle('closeStale', async (targets) => {
    try {
      return { ...(await reaper.close(await factoryHost(orca), targets)), error: null }
    } catch (error) {
      const message = error instanceof HostError ? error.message : 'Cannot clean up sessions'
      return { closed: [], skipped: [], error: message }
    }
  })
}
