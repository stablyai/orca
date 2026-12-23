import { listOrganisations } from './organisations.mjs'
import { sampleMode } from './sample-mode.mjs'

const REPAINT_MS = 5000
const SAMPLE_ORGS = ['sample.example', 'sample.labs']

/**
 * Org switching for the panels and the `organisation` status bar pill. Only names leave the worker.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 * @param {(commandId: string) => Promise<void>} runInShell
 */
export function registerOrganisationSwitcher(orca, engine, runInShell) {
  let sampleActive = SAMPLE_ORGS[0]
  async function view() {
    if (await sampleMode(orca)) {
      return { names: SAMPLE_ORGS, active: sampleActive, sample: true }
    }
    return {
      names: (await listOrganisations(orca)).map((entry) => entry.name),
      active: (await engine.active())?.name ?? '',
      sample: false
    }
  }

  let painted = ''
  async function paint() {
    if (!orca.host?.has('statusBar.update')) {
      return
    }
    const { names, active, sample } = await view()
    const next = names[(names.indexOf(active) + 1) % names.length]
    const patch = sample
      ? { visible: true, text: 'Sample data', tooltip: 'Sample mode: no organisation is open' }
      : active
        ? {
            visible: true,
            text: (names.length > 1 ? `${active} ⇄` : active).slice(0, 64),
            tooltip: (names.length > 1
              ? `Organisation ${active}. Press to switch to ${next}`
              : `Organisation ${active}`
            ).slice(0, 256)
          }
        : { visible: false }
    const key = JSON.stringify(patch)
    if (key !== painted) {
      await orca.host.call('statusBar.update', { id: 'organisation', ...patch })
      painted = key
    }
  }
  // A refused update is retried on the next check.
  const repaint = () => void paint().catch(() => {})

  async function switchTo(name) {
    if (await sampleMode(orca)) {
      sampleActive = SAMPLE_ORGS.includes(name) ? name : sampleActive
      return true
    }
    const switched = await engine.switchTo(name)
    repaint()
    return switched
  }

  orca.commands.register('switch-organisation', async (args) => {
    // The host's org switcher reads and sets the organisation through these ops.
    if (args?.op === 'list') {
      return view()
    }
    if (args?.op === 'switch') {
      await switchTo(String(args.name ?? ''))
      return view()
    }
    const { names, active, sample } = await view()
    if (!sample && names.length > 1) {
      await switchTo(names[(names.indexOf(active) + 1) % names.length])
    }
    // The Quibo window keeps its own selection.
    await runInShell('switch-organisation')
  })
  // Also picks up edited settings.
  setInterval(repaint, REPAINT_MS).unref?.()
  repaint()
}
