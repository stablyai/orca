import { expect, it, vi } from 'vitest'
import { parseHostPluginManifest } from '#shared/plugins/manifest/plugin-manifest'
import { PLUGIN_HOST_API } from '#shared/plugins/workers/plugin-host-api'
import { buildPluginList } from '../discovery/plugin-list-projection'
import { PluginUsageState } from './plugin-usage-state'

const provider = { id: 'quota', title: 'Example quota' }
const manifest = {
  manifestVersion: 2,
  id: 'usage-example',
  name: 'Example',
  version: '1.0.0',
  engines: { orca: '>=1.4.329' },
  execution: 'trusted-worker',
  main: 'main.mjs',
  contributes: { usageProviders: [provider] }
}

it('accepts the declaration without other contributions and rejects ambiguous ownership', () => {
  expect(parseHostPluginManifest(manifest)).toMatchObject({ ok: true })
  expect(parseHostPluginManifest({ ...manifest, main: undefined })).toMatchObject({ ok: false })
  expect(
    parseHostPluginManifest({
      ...manifest,
      contributes: { usageProviders: [provider, { ...provider, title: 'Another title' }] }
    })
  ).toMatchObject({ ok: false })
})

it('refuses oversized or invalid input and does not accept a caller-supplied owner', () => {
  const contract = Reflect.get(PLUGIN_HOST_API, 'usage.publish')
  expect(contract?.params.safeParse({ id: 'quota', usedPercent: 37 }).success).toBe(true)
  for (const input of [
    { id: 'quota', usedPercent: 101 },
    { id: 'quota', usedPercent: 37, ttlMs: 3_600_001 },
    { id: 'quota', usedPercent: 37, pluginId: 'other.example' }
  ]) {
    expect(contract.params.safeParse(input).success).toBe(false)
  }
})

it('isolates identical provider IDs and removes snapshots on expiry or worker loss', () => {
  vi.useFakeTimers()
  try {
    const state = new PluginUsageState()
    const first = new AbortController()
    const second = new AbortController()
    const values = () => state.snapshot().map(({ usedPercent }) => usedPercent)
    expect(
      state.publish(
        'first.example',
        [],
        { id: 'quota', usedPercent: 37, ttlMs: 1000 },
        first.signal
      )
    ).toBe(false)
    expect(
      state.publish(
        'first.example',
        [provider],
        { id: 'quota', usedPercent: 37, ttlMs: 1000 },
        first.signal
      )
    ).toBe(true)
    state.publish(
      'second.example',
      [provider],
      { id: 'quota', usedPercent: 61, ttlMs: 2000 },
      second.signal
    )
    expect(values()).toEqual([37, 61])
    vi.advanceTimersByTime(1000)
    expect(values()).toEqual([61])
    second.abort()
    expect(values()).toEqual([])
    expect(
      state.publish(
        'second.example',
        [provider],
        { id: 'quota', usedPercent: 99, ttlMs: 2000 },
        second.signal
      )
    ).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it('does not clear a replacement snapshot when the preceding worker exits', () => {
  const state = new PluginUsageState()
  const old = new AbortController()
  const replacement = new AbortController()
  state.publish('example', [provider], { id: 'quota', usedPercent: 37, ttlMs: 1000 }, old.signal)
  state.publish(
    'example',
    [provider],
    { id: 'quota', usedPercent: 55, ttlMs: 1000 },
    replacement.signal
  )
  old.abort()
  expect(state.snapshot()).toMatchObject([{ usedPercent: 55 }])
  replacement.abort()
  expect(state.snapshot()).toEqual([])
})

it('includes usage declarations in the installed plugin list reply', async () => {
  const parsed = parseHostPluginManifest(manifest)
  if (!parsed.ok) {
    throw new Error(parsed.error)
  }
  const rows = await buildPluginList(
    {
      getDiscovered: () => [],
      activationState: () => 'approved',
      workerState: () => ({ state: 'inactive', restarts: 0 }),
      activationError: () => null,
      captureLog: () => () => undefined,
      options: { getPluginConsents: () => ({}), getDisabledPlugins: () => [] },
      contentPacks: { commands: { preview: () => [] }, vmRecipes: { preview: () => [] } }
    },
    { version: 1, plugins: {} },
    [
      {
        pluginKey: 'example.usage-example',
        rootDir: '/plugins/usage-example',
        manifest: parsed.manifest,
        consentFingerprint: 'example',
        contentHash: null,
        isDev: true
      }
    ]
  )
  expect(rows).toMatchObject([
    {
      pluginKey: 'example.usage-example',
      usageProviders: [{ id: 'quota', title: 'Example quota' }]
    }
  ])
})
