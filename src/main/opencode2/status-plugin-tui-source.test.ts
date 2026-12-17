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
const CUSTOM: CatalogModel = { providerID: 'custom provider', id: 'my model' }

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
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance']
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it.each<[string, CatalogModel]>([
    ['opencode-go/deepseek-v4.1-flash#high', REQUESTED],
    ['custom provider/my model', CUSTOM]
  ])('resolves setup only once a catalog sync lists %s', async (launchModel, requested) => {
    const setup = await loadTuiSetup(launchModel)
    const catalog = [FALLBACK]
    const arrival = Date.now() + 2_000
    // A remote provider's models reach the TUI catalog only through a sync after they load.
    const { ctx } = openCodeTui(catalog, async () => {
      if (Date.now() >= arrival && !catalog.includes(requested)) {
        catalog.push(requested)
      }
    })

    const listedAtReturn = setup(ctx).then(async (dispose) => {
      const listed = catalog.includes(requested)
      await dispose()
      return listed
    })
    await vi.advanceTimersByTimeAsync(5_000)

    await expect(listedAtReturn).resolves.toBe(true)
  })

  it('resolves setup at the 10 s deadline, starts no sync after it and registers its listener (deadline-during-poll-sleep)', async () => {
    const setup = await loadTuiSetup('opencode-go/deepseek-v4.1-flash')
    const started = Date.now()
    const syncs: number[] = []
    const { ctx, listeners } = openCodeTui([FALLBACK], () => {
      syncs.push(Date.now() - started)
      // ast-grep-ignore: test-no-real-time-wait -- runs under vi.useFakeTimers; a 30 ms sync spans the last poll before the deadline
      return new Promise<void>((resolve) => setTimeout(resolve, 30))
    })
    let returnedAt: number | undefined
    let dispose: (() => Promise<void>) | undefined

    void setup(ctx).then((result) => {
      returnedAt = Date.now() - started
      dispose = result
    })
    await vi.advanceTimersByTimeAsync(20_000)

    expect(returnedAt).toBe(10_000)
    expect(Math.max(...syncs)).toBeLessThan(10_000)
    expect(listeners.size).toBe(1)
    await dispose?.()
    expect(listeners.size).toBe(0)
  })

  it('keeps the 10 s deadline when the wall clock is set back during the wait', async () => {
    const setup = await loadTuiSetup('opencode-go/deepseek-v4.1-flash')
    const started = performance.now()
    const syncs: number[] = []
    const { ctx } = openCodeTui([FALLBACK], async () => {
      syncs.push(performance.now() - started)
    })
    let returnedAt: number | undefined

    void setup(ctx).then(async (dispose) => {
      returnedAt = performance.now() - started
      await dispose()
    })
    await vi.advanceTimersByTimeAsync(1_000)
    vi.setSystemTime(Date.now() - 2_000)
    await vi.advanceTimersByTimeAsync(19_000)

    expect(returnedAt).toBe(10_000)
    expect(Math.max(...syncs)).toBeLessThan(10_000)
  })

  const pendingSync = () => new Promise<void>(() => {})
  const rejectedSync = () => Promise.reject(new Error('catalog offline'))

  it.each<[string, string, CatalogModel[], () => Promise<void>]>([
    ['no launch model is set', '', [FALLBACK], pendingSync],
    ['the provider is empty', '/deepseek-v4.1-flash', [FALLBACK], pendingSync],
    ['the model is empty', 'opencode-go/', [FALLBACK], pendingSync],
    ['the variant is empty', 'opencode-go/deepseek-v4.1-flash#', [FALLBACK], pendingSync],
    ['the provider is blank', ' /deepseek-v4.1-flash', [FALLBACK], pendingSync],
    ['the model is blank', 'opencode-go/ ', [FALLBACK], pendingSync],
    ['the variant is blank', 'opencode-go/deepseek-v4.1-flash# ', [FALLBACK], pendingSync],
    ['the launch model is padded', ' opencode-go/deepseek-v4.1-flash ', [FALLBACK], pendingSync],
    ['the provider is padded', 'opencode-go /deepseek-v4.1-flash', [FALLBACK], pendingSync],
    ['the model is padded', 'opencode-go/deepseek-v4.1-flash #high', [FALLBACK], pendingSync],
    ['the variant is padded', 'opencode-go/deepseek-v4.1-flash# high', [FALLBACK], pendingSync],
    [
      'the launch model ends in a newline',
      'opencode-go/deepseek-v4.1-flash\n',
      [FALLBACK],
      pendingSync
    ],
    [
      'the catalog lists the model while its sync never settles (cached-pending-sync)',
      'opencode-go/deepseek-v4.1-flash#high',
      [FALLBACK, REQUESTED],
      pendingSync
    ],
    [
      'the catalog lists the model while its sync rejects (cached-rejected-sync)',
      'opencode-go/deepseek-v4.1-flash',
      [FALLBACK, REQUESTED],
      rejectedSync
    ]
  ])('resolves setup without waiting when %s', async (_case, launchModel, catalog, sync) => {
    const setup = await loadTuiSetup(launchModel)
    const { ctx } = openCodeTui(catalog, sync)
    let dispose: (() => Promise<void>) | undefined

    void setup(ctx).then((result) => {
      dispose = result
    })
    // Fake timers stay put, so only a setup that never waits on a timer resolves here.
    await new Promise((resolve) => setImmediate(resolve))

    expect(dispose).toBeTypeOf('function')
    await dispose?.()
  })
})
