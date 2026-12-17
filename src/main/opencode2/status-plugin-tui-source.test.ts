import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getOpenCodePluginSource } from '../opencode/status-hooks/plugin-source/status-plugin-module-source'

type CatalogModel = { providerID: string; id: string }
type TuiSetup = (ctx: unknown) => Promise<() => Promise<void>>

const REQUESTED: CatalogModel = { providerID: 'opencode-go', id: 'deepseek-v4.1-flash' }
const FALLBACK: CatalogModel = { providerID: 'opencode', id: 'gpt-6.3-astra' }

const dirs: string[] = []

async function loadTuiSetup(launchModel: string): Promise<TuiSetup> {
  // A pane identity without hook coordinates keeps the plugin from reporting to a live Orca.
  vi.stubEnv('ORCA_PANE_KEY', 'pane-under-test')
  vi.stubEnv('ORCA_OPENCODE_AGENT', 'opencode')
  vi.stubEnv('ORCA_OPENCODE_PLUGIN_API', 'v2')
  vi.stubEnv('ORCA_AGENT_HOOK_ENDPOINT', '')
  vi.stubEnv('ORCA_AGENT_HOOK_PORT', '')
  vi.stubEnv('ORCA_AGENT_HOOK_TOKEN', '')
  vi.stubEnv('ORCA_OPENCODE_LAUNCH_MODEL', launchModel)
  const dir = mkdtempSync(join(tmpdir(), 'orca-opencode2-tui-'))
  dirs.push(dir)
  const entry = join(dir, 'tui.mjs')
  writeFileSync(entry, getOpenCodePluginSource())
  const plugin = await import(/* @vite-ignore */ pathToFileURL(entry).href)
  return plugin.default.setup
}

function openCodeTui(catalog: CatalogModel[], sync: () => Promise<void>) {
  const listeners = new Set<unknown>()
  const ctx = {
    app: { version: '2.5.1' },
    ui: { router: { current: () => ({ type: 'home' }) } },
    data: {
      listen: (handler: unknown) => {
        listeners.add(handler)
        return () => listeners.delete(handler)
      },
      session: { status: () => 'idle', root: (sessionID: string) => sessionID },
      location: { model: { list: () => catalog, sync } }
    }
  }
  return { ctx, listeners }
}

describe('OpenCode 2 TUI launch model gate', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date']
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('holds setup, and with it the first frame, until the catalog lists the launch model', async () => {
    const setup = await loadTuiSetup('opencode-go/deepseek-v4.1-flash#high')
    const catalog = [FALLBACK]
    const arrival = Date.now() + 2_000
    // A remote provider's models reach the TUI catalog only through a sync after they load.
    const { ctx } = openCodeTui(catalog, async () => {
      if (Date.now() >= arrival && !catalog.includes(REQUESTED)) {
        catalog.push(REQUESTED)
      }
    })

    const listedAtReturn = setup(ctx).then(async (dispose) => {
      const listed = catalog.includes(REQUESTED)
      await dispose()
      return listed
    })
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(listedAtReturn).resolves.toBe(true)
  })

  it('gives up within the readiness budget and still reports status', async () => {
    const setup = await loadTuiSetup('opencode-go/deepseek-v4.1-flash')
    const { ctx, listeners } = openCodeTui([FALLBACK], async () => {})
    let dispose: (() => Promise<void>) | undefined

    void setup(ctx).then((result) => {
      dispose = result
    })
    await vi.advanceTimersByTimeAsync(20_000)

    expect(dispose).toBeTypeOf('function')
    expect(listeners.size).toBe(1)
    await dispose?.()
    expect(listeners.size).toBe(0)
  })

  it.each([
    ['no launch model was set', ''],
    ['the catalog already lists the launch model', 'opencode-go/deepseek-v4.1-flash']
  ])('does not wait when %s', async (_case, launchModel) => {
    const setup = await loadTuiSetup(launchModel)
    const { ctx } = openCodeTui([FALLBACK, REQUESTED], async () => {})
    let dispose: (() => Promise<void>) | undefined

    void setup(ctx).then((result) => {
      dispose = result
    })
    await new Promise((resolve) => setImmediate(resolve))

    expect(dispose).toBeTypeOf('function')
    await dispose?.()
  })
})
