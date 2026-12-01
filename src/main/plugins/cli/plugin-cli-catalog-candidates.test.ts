import { describe, expect, it } from 'vitest'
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

function catalogState(
  id: string,
  url: string,
  flags: { official?: boolean; managed?: boolean } = {}
): PluginMarketplaceSourceState {
  return {
    id,
    source: { kind: 'git', url, ref: CATALOG.ref },
    addedAt: 0,
    marketplace: null,
    stale: false,
    official: flags.official === true,
    ...(flags.managed ? { managed: true } : {})
  }
}

const EXACT = catalogState('cat-exact', CATALOG.url)
const BARE = catalogState('cat-bare', 'https://github.com/acme/catalog')
const SSH = catalogState('cat-ssh', 'git@github.com:acme/catalog.git')

function catalogs(
  sourceReads: PluginMarketplaceSourceState[][],
  previewError: string
): PluginCliCatalogs {
  let reads = 0
  const fail = async (): Promise<never> => {
    throw new Error(previewError)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these paths only list, refresh and preview.
  return {
    marketplace: {
      listSources: async () => sourceReads[Math.min(reads++, sourceReads.length - 1)],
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
    installer: { preview: fail, previewInstalledUpdate: fail }
  } as never
}

function update(
  sourceReads: PluginMarketplaceSourceState[][],
  previewError = 'plugin acme.notes is not listed by marketplace cat-exact'
): Promise<unknown> {
  return catalogUpdateCandidate(HOST, catalogs(sourceReads, previewError), ENTRY, true).then(
    () => null,
    (error: unknown) => error
  )
}

describe('catalog update of a catalog registered under several spellings', () => {
  it('refuses with --all and steps to remove each extra spelling', async () => {
    expect(await update([[BARE, SSH]])).toMatchObject({
      code: 'plugin_install_failed',
      data: {
        reason: 'plugin_catalog_registered_twice',
        nextSteps: [
          'Remove the extra spelling git@github.com:acme/catalog.git: `orca plugin catalog rm cat-ssh`.',
          'Then run the command again.'
        ]
      }
    })
  })

  it('keeps the catalog that cannot be removed and removes the other', async () => {
    const official = catalogState('cat-official', SSH.source.url, { official: true })

    expect(await update([[BARE, official]])).toMatchObject({
      data: {
        nextSteps: [
          'Remove the extra spelling https://github.com/acme/catalog: `orca plugin catalog rm cat-bare`.',
          'Then run the command again.'
        ]
      }
    })
  })

  it('offers a reinstall when no extra spelling can be removed', async () => {
    const official = catalogState('cat-official', SSH.source.url, { official: true })
    const managed = catalogState('cat-team', BARE.source.url, { managed: true })

    expect(await update([[managed, official]])).toMatchObject({
      data: {
        reason: 'plugin_catalog_registered_twice',
        nextSteps: [
          expect.stringContaining('cannot be removed'),
          'Reinstall from one of them: `orca plugin uninstall acme.notes`, then `orca plugin install acme.notes --catalog cat-team`.'
        ]
      }
    })
  })

  it('updates from the exact registration even when another spelling is also registered', async () => {
    const failure = await update([[EXACT, SSH]])

    expect(failure).toMatchObject({ message: expect.stringContaining('could not be updated') })
    expect(failure).not.toMatchObject({ data: { reason: 'plugin_catalog_registered_twice' } })
  })

  it('keeps the reason when the duplicate appears after the first check', async () => {
    expect(
      await update(
        [[EXACT], [BARE, SSH]],
        'acme.notes is installed from x, which is registered under more than one spelling'
      )
    ).toMatchObject({ data: { reason: 'plugin_catalog_registered_twice' } })
  })
})

describe('catalog preview failures', () => {
  it('names the plugin, not a download, for a refusal', async () => {
    expect(await update([[EXACT]])).toMatchObject({
      code: 'plugin_install_failed',
      message:
        'acme.notes could not be updated from its catalog: plugin acme.notes is not listed by marketplace cat-exact'
    })
  })

  it('stays a Git sign-in failure on the plugin repository for install and update', async () => {
    const install = await catalogInstallCandidate(
      HOST,
      catalogs([[EXACT]], AUTH_ERROR),
      ENTRY.pluginKey,
      undefined
    ).catch((error: unknown) => error)

    for (const failure of [install, await update([[EXACT]], AUTH_ERROR)]) {
      expect(failure).toMatchObject({ code: 'git_auth_failed', data: { url: PLUGIN_URL } })
    }
  })
})
