// The `sampleData` setting, and whether the inbox on screen holds sample rows.
import { isFixtureMode } from './quibo-core.mjs'

let inboxShowsSample = false

/** @param {import('orca/worker').OrcaWorker} orca */
export async function sampleMode(orca) {
  return isFixtureMode() || (await orca.settings.get('sampleData')) === true
}

export function noteInbox(sample) {
  inboxShowsSample = sample
}

/** True while a send could come from a sample screen. */
export async function sendBlocked(orca) {
  return inboxShowsSample || (await sampleMode(orca))
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerSampleMode(orca) {
  orca.panels.handle('sample-data', async (input) => {
    await orca.settings.set('sampleData', input?.on === true)
    return null
  })
}
