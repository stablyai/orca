import { createArchitectInbox, findArchitect } from './architect.mjs'
import { createContextMeter } from './context-meter.mjs'
import { buildWorkerList, createHerdrAdapter, HerdrError, MAX_WORKERS } from './quibo-herdr.mjs'

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerWorkerHandlers(orca, selectedProject) {
  const architectInbox = createArchitectInbox(orca, selectedProject)
  const contextMeter = createContextMeter()

  async function herdr() {
    const session = String((await orca.settings.get('herdrSession')) ?? '').trim()
    return createHerdrAdapter({ session: session || undefined })
  }

  orca.panels.handle('workers', async () => {
    const inbox = await architectInbox()
    try {
      const agents = await (await herdr()).agents()
      const found = findArchitect(agents)
      const architect = { agent: found && { name: found.name, status: found.status }, ...inbox }
      const list = buildWorkerList(agents)
      const panes = Object.values(list.groups).flatMap((group) => group.map((row) => row.paneId))
      const context = await contextMeter.rows(agents, new Set([...panes, found?.paneId]))
      const shownArchitect = { ...architect, paneId: found?.paneId ?? null }
      return { list, max: MAX_WORKERS, architect: shownArchitect, context, error: null }
    } catch (error) {
      const message = error instanceof HerdrError ? error.message : 'Cannot read agents from herdr'
      const offline = { agent: null, paneId: null, ...inbox }
      return { list: null, max: MAX_WORKERS, architect: offline, context: {}, error: message }
    }
  })

  // The target is looked up here, so a panel cannot focus an arbitrary pane.
  orca.panels.handle('focusArchitect', async () => {
    try {
      const adapter = await herdr()
      const found = findArchitect(await adapter.agents())
      if (!found) {
        return { error: 'No architect pane is running' }
      }
      await adapter.focus(found.paneId)
      return { error: null }
    } catch (error) {
      return { error: error instanceof HerdrError ? error.message : 'Cannot focus the pane' }
    }
  })

  // Only a click in the panel reaches this; the live agents are checked again here.
  orca.panels.handle('compact', async (input) => {
    try {
      return await contextMeter.compact(await herdr(), input)
    } catch (error) {
      return { error: error instanceof HerdrError ? error.message : 'Cannot send compact' }
    }
  })
}
