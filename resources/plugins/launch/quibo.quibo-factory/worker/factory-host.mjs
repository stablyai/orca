import {
  createFixtureHost,
  createHerdrAdapter,
  createOrcaAdapter,
  createTransitionAdapter
} from './quibo-herdr.mjs'
import { isFixtureMode } from './quibo-core.mjs'

/**
 * Legacy herdr panes and the app's own panes behind one host adapter.
 * @param {import('orca/worker').OrcaWorker} orca
 */
export async function factoryHost(orca) {
  if (isFixtureMode()) {
    return createFixtureHost()
  }
  const session = String((await orca.settings.get('herdrSession')) ?? '').trim()
  const program = String((await orca.settings.get('orcaCliPath')) ?? '').trim()
  return createTransitionAdapter(
    createOrcaAdapter({ program: program || undefined }),
    createHerdrAdapter({ session: session || undefined })
  )
}
