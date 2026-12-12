import { describe, expect, it } from 'vitest'
import { PluginCliError } from '../../../shared/plugins/approval/plugin-cli-approval'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginMarketplaceSourceState } from '../catalog/plugin-marketplace-projection'
import {
  catalogInstallCandidate,
  catalogUpdateCandidate,
  type PluginCliCatalogs
} from './plugin-cli-catalog-candidates'

const HOST = {
  userDataPath: '/nonexistent',
  hostVersion: '1.0.0',
  executionHost: 'this host',
  blockedPluginReason: () => null
}
const CATALOG = { url: 'https://github.com/acme/catalog.git', ref: 'main' }
const PLUGIN_URL = 'https://github.com/acme/notes.git'
const AUTH_ERROR = `fatal: Authentication failed for '${PLUGIN_URL}/'`

const ENTRY: PluginLockEntry = {
  pluginKey: 'acme.notes',
  version: '1.0.0',
  source: {
    kind: 'marketplace',
    marketplace: { ...CATALOG, resolvedCommit: 'c'.repeat(40) },
    plugin: { url: PLUGIN_URL, ref: 'main' }
  },
  resolvedCommit: null,
  contentHash: 'a'.repeat(64),
  consentFingerprint: 'fingerprint',
  installedAt: 0
}

function catalogState(id: string, url: string): PluginMarketplaceSourceState {
  return {
    id,
    source: { kind: 'git', url, ref: CATALOG.ref },
    addedAt: 0,
    marketplace: null,
    stale: false,
    official: false
  }
}

const EXACT = catalogState('cat-exact', CATALOG.url)
const BARE = catalogState('cat-bare', 'https://github.com/acme/catalog')
const SSH = catalogState('cat-ssh', 'git@github.com:acme/catalog.git')

const PREVIEW = {
  marketplaceSourceId: EXACT.id,
  marketplaceName: 'Acme',
  marketplaceCommit: 'd'.repeat(40),
  pluginKey: ENTRY.pluginKey,
  source: { url: PLUGIN_URL, ref: 'main' },
  resolvedCommit: 'e'.repeat(40),
  contentHash: 'f'.repeat(64),
  consentFingerprint: 'next',
  manifest: {},
  official: false
}

function failWith(message: string): () => Promise<never> {
  return async () => {
    throw new Error(message)
  }
}

/** `preview` of a catalog id always succeeds, so only a fresh `previewInstalledUpdate` can refuse. */
function catalogs(
  sources: PluginMarketplaceSourceState[],
  previewInstalledUpdate: () => Promise<unknown>,
  installPreview: () => Promise<unknown> = async () => PREVIEW
): PluginCliCatalogs {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths only list, refresh and preview.
  return {
    marketplace: {
      listSources: async () => sources,
      listPlugins: async () => [
        {
          pluginKey: ENTRY.pluginKey,
          marketplaceSourceId: EXACT.id,
          official: false,
          source: { url: PLUGIN_URL, ref: 'main' }
        }
      ],
      refreshSource: async () => EXACT,
      findPlugin: async () => ({ pluginKey: ENTRY.pluginKey })
    },
    installer: { preview: installPreview, previewInstalledUpdate }
  } as never
}

function update(
  sources: PluginMarketplaceSourceState[],
  previewInstalledUpdate: () => Promise<unknown>
): Promise<unknown> {
  return catalogUpdateCandidate(HOST, catalogs(sources, previewInstalledUpdate), ENTRY, true).catch(
    (error: unknown) => error
  )
}

describe('catalog update', () => {
  it('updates from the exact catalog even when another spelling is also registered', async () => {
    expect(await update([EXACT, SSH], async () => PREVIEW)).toMatchObject({
      pluginKey: ENTRY.pluginKey,
      source: { kind: 'catalog', url: PLUGIN_URL, catalog: { id: EXACT.id, url: CATALOG.url } }
    })
  })

  it('refuses a catalog left only under other spellings, without previewing or uninstall advice', async () => {
    let previewed = false
    const failure = await update([BARE, SSH], async () => {
      previewed = true
      return PREVIEW
    })

    expect(previewed).toBe(false)
    expect(failure).toMatchObject({
      code: 'plugin_install_failed',
      message: expect.stringContaining('registered under more than one spelling'),
      data: { reason: 'plugin_catalog_registered_twice' }
    })
    const steps = failure instanceof PluginCliError ? failure.data.nextSteps.join(' ') : ''
    expect(steps).toContain('check which spelling serves acme.notes before removing any')
    expect(steps).not.toMatch(/uninstall|`orca /)
  })

  it.each([
    ['the lock changed', 'plugin acme.notes was not installed from a marketplace'],
    [
      'the catalog became ambiguous',
      'acme.notes is installed from https://github.com/acme/catalog.git, which is registered under more than one spelling; remove the extra catalog first'
    ]
  ])('re-checks the installed source before previewing: %s', async (_case, refusal) => {
    expect(await update([EXACT], failWith(refusal))).toMatchObject({
      code: 'plugin_install_failed',
      message: `acme.notes could not be updated from its catalog: ${refusal}`
    })
  })

  it('keeps a Git sign-in failure as one for update and install previews', async () => {
    const install = await catalogInstallCandidate(
      HOST,
      catalogs([EXACT], failWith(AUTH_ERROR), failWith(AUTH_ERROR)),
      ENTRY.pluginKey,
      undefined
    ).catch((error: unknown) => error)

    for (const failure of [install, await update([EXACT], failWith(AUTH_ERROR))]) {
      expect(failure).toMatchObject({ code: 'git_auth_failed', data: { url: PLUGIN_URL } })
    }
  })
})
