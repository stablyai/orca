import { createArchitectInbox, findArchitect } from './architect.mjs'
import { buildWorkerList, createHerdrAdapter, HerdrError, MAX_WORKERS } from './quibo-herdr.mjs'

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerWorkerHandlers(orca, selectedProject) {
  const architectInbox = createArchitectInbox(orca, selectedProject)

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
      return { list: buildWorkerList(agents), max: MAX_WORKERS, architect, error: null }
    } catch (error) {
      const message = error instanceof HerdrError ? error.message : 'Cannot read agents from herdr'
      return { list: null, max: MAX_WORKERS, architect: { agent: null, ...inbox }, error: message }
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
}
