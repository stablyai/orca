import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => root, on: () => {} } }))

const RULE = { priority: 1, condition: { urlFilter: 'ads' }, action: { type: 'block' } }
let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-extension-rules-'))
  await writeFile(join(root, 'list.json'), JSON.stringify([{ ...RULE, id: 1 }]))
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

/** The extension's rules in a fresh process over the same saved files. */
async function launch() {
  vi.resetModules()
  const { DnrEngine } = await import('../engine')
  const { DnrExtensionRules } = await import('./browser-extension-dnr-extension-rules')
  const { getBrowserExtensionDnrStore } = await import('./browser-extension-dnr-store')
  const host = {
    engine: new DnrEngine(),
    profileId: 'default',
    staticRuleLimit: () => 30_000,
    changed: () => {}
  }
  const extension: Electron.Extension = {
    id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    manifest: {
      declarative_net_request: {
        rule_resources: [
          { id: 'basic', enabled: true, path: 'list.json' },
          { id: 'social', enabled: true, path: 'list.json' },
          { id: 'strict', enabled: false, path: 'list.json' }
        ]
      }
    },
    name: 'Blocker',
    path: root,
    url: '',
    version: '1',
    dynamicId: ''
  }
  const rules = new DnrExtensionRules(host, extension, 0, false)
  await rules.load()
  const active = () =>
    rules.enqueue(() => ({
      lists: rules.enabledRulesetIds(),
      own: rules.getRules('dynamic').map((rule) => rule.id)
    }))
  return { rules, active, engine: host.engine, quit: () => getBrowserExtensionDnrStore().close() }
}

async function savedFile(): Promise<string> {
  const directory = join(root, 'browser-extensions')
  const entries = await readdir(directory, { recursive: true, withFileTypes: true })
  const file = entries.find((entry) => entry.isFile())
  return join(file?.parentPath ?? directory, file?.name ?? 'missing')
}

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'keeps an ad blocker’s saved rules when they cannot be read as it loads',
  async () => {
    const first = await launch()
    await first.rules.updateEnabledRulesets(['strict'], ['social'])
    await first.rules.updateRules('dynamic', [], [{ ...RULE, id: 1 }])
    await first.quit()

    await chmod(await savedFile(), 0)
    const second = await launch()
    // It still blocks with the lists it ships with, and session rules need no file.
    expect((await second.active()).lists).toEqual(['basic', 'social'])
    await second.rules.updateRules('session', [], [{ ...RULE, id: 9 }])
    const refused = second.rules.updateRules('dynamic', [], [{ ...RULE, id: 2 }])
    const error = await refused.catch((reason: unknown) => reason)
    await chmod(await savedFile(), 0o600)
    const switched = vi.spyOn(second.engine, 'setRuleset')
    await second.rules.updateRules('dynamic', [], [{ ...RULE, id: 3 }])
    // Requests are filtered all along: the new list is on before the old one goes off.
    const lists = switched.mock.calls.flatMap(([, source, index]) =>
      source.kind === 'static' ? [`${source.id} ${index ? 'on' : 'off'}`] : []
    )
    expect(lists).toEqual(['basic on', 'strict on', 'social off'])
    await second.quit()

    expect(await (await launch()).active()).toEqual({ lists: ['basic', 'strict'], own: [1, 3] })
    expect(error).toBeInstanceOf(Error)
  }
)
