import { buildWorkerList, createHerdrAdapter, HerdrError, MAX_WORKERS } from './quibo-herdr.mjs'

/** @param {import('orca/worker').OrcaWorkerApi} orca */
export function registerWorkerHandlers(orca) {
  orca.panels.handle('workers', async () => {
    const session = String((await orca.settings.get('herdrSession')) ?? '').trim()
    try {
      const agents = await createHerdrAdapter({ session: session || undefined }).agents()
      return { list: buildWorkerList(agents), max: MAX_WORKERS, error: null }
    } catch (error) {
      const message = error instanceof HerdrError ? error.message : 'Cannot read agents from herdr'
      return { list: null, max: MAX_WORKERS, error: message }
    }
  })
}
