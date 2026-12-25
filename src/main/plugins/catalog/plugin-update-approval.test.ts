import { describe, expect, it, vi } from 'vitest'
import { fingerprintPluginConsent } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import {
  installCatalogReleaseWithApproval,
  readUpdatePreviewComparison
} from './plugin-update-approval'

const KEY = 'samples.demo'

type ManifestOverrides = Omit<Partial<PluginManifest>, 'contributes'> & {
  contributes?: Partial<PluginManifest['contributes']>
}

function manifest(overrides: ManifestOverrides = {}): PluginManifest {
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    id: 'demo',
    publisher: 'samples',
    name: 'Demo',
    version: '1.0.0',
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: [],
    ...overrides
  })
}

function discovered(m: PluginManifest, contentHash: string, isDev = false): ValidDiscoveredPlugin {
  return {
    pluginKey: KEY,
    rootDir: `/plugins/${KEY}/${contentHash}`,
    manifest: m,
    consentFingerprint: fingerprintPluginConsent(m, contentHash),
    contentHash,
    isDev
  }
}

const SAMPLES = {
  data: () => manifest({ contributes: { languagePacks: [{ locale: 'fr', path: 'fr.json' }] } }),
  declarative: () =>
    manifest({
      capabilities: [],
      contributes: {
        commands: [{ id: 'demo.open', title: 'Open', action: 'sidebar.left.toggle' }],
        keybindings: [{ command: 'demo.open', key: 'CmdOrCtrl+Shift+9' }]
      }
    }),
  'sandboxed-ui': () =>
    manifest({ contributes: { panels: [{ id: 'dash', title: 'Dash', entry: 'panel.html' }] } }),
  'trusted-worker': () =>
    manifest({ main: 'worker.js', capabilities: [{ kind: 'notifications:show' }] })
} satisfies Record<string, () => PluginManifest>

/** Runs an update from `before` (approved unless `approved: false`) to `after`. */
async function runUpdate(options: {
  before: PluginManifest
  after: PluginManifest
  approved?: boolean
  repositoryMoved?: boolean
  dev?: boolean
  disabledDuringInstall?: boolean
  enableIfData?: boolean
  /** Another install of the key commits while this one waits in the queue. */
  concurrentInstall?: boolean
}) {
  const previous = discovered(options.before, 'sha-old', options.dev)
  const next = discovered(options.after, 'sha-new')
  let current = previous
  const consents: Record<string, string> = {}
  const disabled: string[] = []
  if (options.approved !== false) {
    consents[KEY] = previous.consentFingerprint
  }
  const approve = vi.fn(async (pluginKey: string, fingerprint: string) => {
    consents[pluginKey] = fingerprint
  })
  const outcome = await installCatalogReleaseWithApproval({
    pluginKey: KEY,
    pluginService: {
      options: {
        isPluginSystemEnabled: () => true,
        getPluginConsents: () => consents,
        getDisabledPlugins: () => disabled
      },
      findValidPlugin: () => current,
      refresh: async () => {
        current = next
      }
    },
    install: async () => {
      if (options.disabledDuringInstall) {
        disabled.push(KEY)
      }
      return installed()
    },
    approve,
    ...(options.enableIfData ? { enableIfData: {} } : {})
  })
  return { outcome, approve, consents, next }

  function installed() {
    return {
      ok: true as const,
      pluginKey: KEY,
      version: '1.1.0',
      contentHash: 'sha-new',
      resolvedCommit: null,
      consentFingerprint: next.consentFingerprint,
      // Why: the staged install reports what it replaced, read inside the install queue.
      replacedContentHash: options.concurrentInstall ? 'sha-other' : 'sha-old',
      ...(options.repositoryMoved ? { repositoryMoved: true as const } : {})
    }
  }
}

describe('catalog update approval', () => {
  it('does not re-enable a plugin the user disabled while its update installed', async () => {
    const before = SAMPLES['trusted-worker']()
    const after = { ...SAMPLES['trusted-worker'](), version: '1.1.0' }
    const { outcome, approve } = await runUpdate({ before, after, disabledDuringInstall: true })
    expect(outcome).toMatchObject({ ok: true, needsReview: true })
    expect(approve).not.toHaveBeenCalled()
  })

  for (const [type, sample] of Object.entries(SAMPLES)) {
    it(`keeps a ${type} plugin approved when an update changes only its content`, async () => {
      const before = sample()
      const after = { ...sample(), version: '1.1.0' }
      const { outcome, consents, next } = await runUpdate({ before, after })
      expect(outcome).toMatchObject({ ok: true, needsReview: false })
      expect(consents[KEY]).toBe(next.consentFingerprint)
    })

    it(`asks again when a ${type} update adds a capability`, async () => {
      const before = sample()
      const after = {
        ...sample(),
        version: '1.1.0',
        main: 'worker.js',
        capabilities: [...before.capabilities, { kind: 'terminal:send' as const }]
      }
      const { outcome, approve } = await runUpdate({ before, after })
      expect(outcome).toMatchObject({ ok: true, needsReview: true })
      expect(approve).not.toHaveBeenCalled()
    })
  }

  it('asks again when the execution profile rises', async () => {
    const { outcome, approve } = await runUpdate({
      before: SAMPLES.data(),
      after: SAMPLES['sandboxed-ui']()
    })
    expect(outcome).toMatchObject({ needsReview: true })
    expect(approve).not.toHaveBeenCalled()
  })

  it('asks again for a new global shortcut, command, panel or event', async () => {
    const declarative = SAMPLES.declarative()
    const newShortcut = manifest({
      contributes: {
        ...declarative.contributes,
        keybindings: [{ command: 'demo.open', key: 'CmdOrCtrl+Shift+8' }]
      }
    })
    const panel = SAMPLES['sandboxed-ui']()
    const newPanel = manifest({
      contributes: {
        panels: [...panel.contributes.panels, { id: 'more', title: 'More', entry: 'more.html' }]
      }
    })
    const worker = SAMPLES['trusted-worker']()
    const newEvent = manifest({
      main: 'worker.js',
      capabilities: [{ kind: 'notifications:show' }, { kind: 'workspace:read' }],
      contributes: { events: [{ on: 'workspace.created' }] }
    })
    const workerWithRead = manifest({
      main: 'worker.js',
      capabilities: [{ kind: 'notifications:show' }, { kind: 'workspace:read' }]
    })
    for (const [before, after] of [
      [declarative, newShortcut],
      [panel, newPanel],
      [workerWithRead, newEvent]
    ] as const) {
      const { outcome } = await runUpdate({ before, after })
      expect(outcome).toMatchObject({ needsReview: true })
    }
    // Removing access never re-asks.
    const { outcome } = await runUpdate({ before: workerWithRead, after: worker })
    expect(outcome).toMatchObject({ needsReview: false })
  })

  it('keeps approval when only display text of a setting or status bar item changes', async () => {
    const withItems = (
      setting: Partial<PluginManifest['contributes']['settings'][number]>,
      item: Partial<PluginManifest['contributes']['statusBarItems'][number]>
    ): PluginManifest =>
      manifest({
        capabilities: [{ kind: 'settings:own' }],
        contributes: {
          panels: [{ id: 'dash', title: 'Dash', entry: 'panel.html' }],
          commands: [
            { id: 'demo.open', title: 'Open', action: 'sidebar.left.toggle' },
            { id: 'demo.close', title: 'Close', action: 'sidebar.right.toggle' }
          ],
          settings: [{ key: 'grid', type: 'string', title: 'Grid', enum: ['a', 'b'], ...setting }],
          statusBarItems: [{ id: 'mode', command: 'demo.open', text: 'Mode', ...item }]
        }
      })
    const before = withItems({}, {})
    const displayOnly = withItems(
      { title: 'Grid style', description: 'Shown grid', enumLabels: ['A', 'B'], placeholder: 'a' },
      {
        text: 'Display mode',
        tooltip: 'Mode label',
        icon: 'bell',
        tone: 'warning',
        alignment: 'left'
      }
    )
    expect((await runUpdate({ before, after: displayOnly })).outcome).toMatchObject({
      needsReview: false
    })
    for (const after of [
      withItems({ type: 'number', enum: undefined }, {}),
      withItems({ enum: ['a', 'b', 'c'] }, {}),
      withItems({ key: 'other' }, {}),
      withItems({}, { command: 'demo.close' }),
      withItems({}, { id: 'other' })
    ]) {
      expect((await runUpdate({ before, after })).outcome).toMatchObject({ needsReview: true })
    }
  })

  it('always asks again for a moved repository, a development override or no prior approval', async () => {
    const before = SAMPLES['trusted-worker']()
    const after = { ...before, version: '1.1.0' }
    for (const options of [{ repositoryMoved: true }, { dev: true }, { approved: false }]) {
      const { outcome, approve } = await runUpdate({ before, after, ...options })
      expect(approve).not.toHaveBeenCalled()
      expect(outcome.ok).toBe(true)
      if (options.repositoryMoved) {
        expect(outcome).toMatchObject({ needsReview: true })
      }
    }
  })

  it('names additions only over an approved install, against the version it compared', async () => {
    const cli = (...handlers: string[]) =>
      pluginManifestSchema.parse({
        manifestVersion: 2,
        id: 'demo',
        publisher: 'samples',
        name: 'Demo',
        version: '1.0.0',
        execution: 'trusted-worker',
        main: 'worker.js',
        engines: { orca: '>=1.4.323' },
        capabilities: handlers.map((handler) => ({ kind: 'cli:request', handler }))
      })
    const installed = discovered(cli('notes.list'), 'sha-old')
    const target = { manifest: cli('notes.list', 'notes.delete') }
    const source = (consents: Record<string, string>) => ({
      isPluginSystemEnabled: () => true,
      getPluginConsents: () => consents,
      getDisabledPlugins: () => []
    })
    expect(await readUpdatePreviewComparison(source({}), installed, target)).toBeNull()
    const compared = await readUpdatePreviewComparison(
      source({ [KEY]: installed.consentFingerprint }),
      installed,
      target
    )
    expect(compared?.accessGrowth.addedCapabilities).toEqual([
      { kind: 'cli:request', handler: 'notes.delete' }
    ])
    expect(compared?.accessGrowthBaseline).toBe(installed.consentFingerprint)
  })

  it('reports the approved version an install replaced', async () => {
    const before = SAMPLES['trusted-worker']()
    const after = { ...before, version: '1.1.0' }
    const approved = await runUpdate({ before, after })
    expect(approved.outcome).toMatchObject({
      replacedApprovedFingerprint: discovered(before, 'sha-old').consentFingerprint
    })
    const unapproved = await runUpdate({ before, after, approved: false })
    expect(unapproved.outcome).toMatchObject({ replacedApprovedFingerprint: null })
  })

  it('trusts no approval when another install replaced the version while this one queued', async () => {
    const before = SAMPLES['trusted-worker']()
    const after = { ...before, version: '1.1.0' }
    const { outcome, approve } = await runUpdate({ before, after, concurrentInstall: true })
    expect(approve).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ replacedApprovedFingerprint: null, needsReview: true })
  })
})
