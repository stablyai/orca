import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { fingerprintPluginConsent } from '../../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginService } from '../plugin-service'
import { installTestPlugin } from '../plugin-service.test-fixture'
import { installCatalogReleaseWithApproval } from './plugin-update-approval'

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
  disabledDuringWait?: boolean
  enableIfData?: boolean
}) {
  const previous = discovered(options.before, 'sha-old', options.dev)
  const next = discovered(options.after, 'sha-new')
  let current = previous
  const consents: Record<string, string> = {}
  const disabled: string[] = []
  const steps: string[] = []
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
      isBeingRemoved: () => false,
      refresh: async () => {
        steps.push('new version runs')
        current = next
      },
      replaceVersion: async (_key, replace) => {
        steps.push('no post under way')
        if (options.disabledDuringWait) {
          disabled.push(KEY)
        }
        const result = await replace()
        steps.push('posts may go')
        return result
      }
    },
    install: async () => {
      steps.push('installed')
      if (options.disabledDuringInstall) {
        disabled.push(KEY)
      }
      return installed()
    },
    approve,
    ...(options.enableIfData ? { enableIfData: {} } : {})
  })
  return { outcome, approve, consents, next, steps }

  function installed() {
    return {
      ok: true as const,
      pluginKey: KEY,
      version: '1.1.0',
      contentHash: 'sha-new',
      resolvedCommit: null,
      consentFingerprint: next.consentFingerprint,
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

  // Any refresh starts what is installed, so a chat post has to be over before that.
  it('installs and starts the new version only while no chat post is under way', async () => {
    const before = SAMPLES['trusted-worker']()
    const { steps } = await runUpdate({ before, after: { ...before, version: '1.1.0' } })
    expect(steps).toEqual([
      'no post under way',
      'installed',
      'no post under way',
      'new version runs',
      'posts may go',
      'posts may go'
    ])
  })

  // The wait for a post can take 30 seconds, and approving the update would turn it on again.
  it('installs nothing when the plugin was turned off while an update waited', async () => {
    const before = SAMPLES['trusted-worker']()
    const after = { ...before, version: '1.1.0' }
    const { outcome, steps } = await runUpdate({ before, after, disabledDuringWait: true })
    expect(outcome.ok).toBe(false)
    expect(steps).not.toContain('installed')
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
})

describe('an update of a plugin that is installed for real', () => {
  /** An approved translation, and `update`, which brings one that works. */
  async function startOrca(translation: string) {
    const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-update-'))
    const install = (version: string, file: string) =>
      installTestPlugin(
        userDataPath,
        {
          id: 'demo',
          version,
          contributes: { languagePacks: [{ locale: 'fr', path: 'fr.json' }] }
        },
        { 'fr.json': file }
      )
    const old = await install('1.0.0', translation)
    const consents = { [KEY]: old.consentFingerprint }
    const service = new PluginService({
      userDataPath,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => consents,
      getDevPluginPaths: () => []
    })
    onTestFinished(async () => {
      await service.dispose()
      await rm(userDataPath, { recursive: true, force: true })
    })
    await service.initialize()
    const update = () =>
      installCatalogReleaseWithApproval({
        pluginKey: KEY,
        pluginService: service,
        install: async () => {
          const next = await install('1.1.0', '{"greeting":"Bonjour"}')
          return { ok: true, ...next, version: '1.1.0', resolvedCommit: null }
        },
        approve: async (_key, fingerprint) => {
          consents[KEY] = fingerprint
        }
      })
    return { service, update }
  }

  it('repairs a plugin whose content is broken', async () => {
    const { service, update } = await startOrca('{')
    expect(service.activationError(KEY)).not.toBeNull()
    expect(await update()).toMatchObject({ ok: true, needsReview: false })
    expect(service.findValidPlugin(KEY)?.manifest.version).toBe('1.1.0')
  })

  it('does not bring back a plugin that is being removed', async () => {
    const { service, update } = await startOrca('{"greeting":"Salut"}')
    const files = Promise.withResolvers<void>()
    const removed = service.removePlugin(KEY, () => files.promise)
    await vi.waitFor(() => expect(service.isBeingRemoved(KEY)).toBe(true))
    expect(await update()).toMatchObject({ ok: false })
    files.resolve()
    await removed
  }, 5_000)
})
