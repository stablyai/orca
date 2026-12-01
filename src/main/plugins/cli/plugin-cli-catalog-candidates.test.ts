import { describe, expect, it } from 'vitest'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginMarketplaceSourceState } from '../catalog/plugin-marketplace-projection'
import {
  catalogInstallCandidate,
  catalogUpdateCandidate,
  type PluginCliCatalogs
} from './plugin-cli-catalog-candidates'
import { catalogRegisteredTwiceError } from './plugin-cli-catalog-registered-twice'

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
const OFFICIAL = catalogState('cat-official', SSH.source.url, { official: true })
const TEAM = catalogState('cat-team', BARE.source.url, { managed: true })
const NOT_LISTED = 'plugin acme.notes is not listed by marketplace cat-exact'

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

function catalogs(
  sourceReads: PluginMarketplaceSourceState[][],
  preview: (sourceId: string) => Promise<unknown>,
  listing: ReadonlySet<string> = new Set([EXACT.id])
): PluginCliCatalogs {
  let reads = 0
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
      findPlugin: async (sourceId: string) =>
        listing.has(sourceId) ? { pluginKey: ENTRY.pluginKey } : null
    },
    installer: { preview }
  } as never
}

function failWith(message: string): () => Promise<never> {
  return async () => {
    throw new Error(message)
  }
}

function update(
  sourceReads: PluginMarketplaceSourceState[][],
  preview: (sourceId: string) => Promise<unknown> = failWith(NOT_LISTED),
  listing?: ReadonlySet<string>
): Promise<unknown> {
  return catalogUpdateCandidate(HOST, catalogs(sourceReads, preview, listing), ENTRY, true).catch(
    (error: unknown) => error
  )
}

describe('catalog update attribution', () => {
  it('previews the exact catalog even when another spelling is also registered', async () => {
    const previewed: string[] = []
    const candidate = await update([[EXACT, SSH]], async (sourceId) => {
      previewed.push(sourceId)
      return PREVIEW
    })

    expect(previewed).toEqual([EXACT.id])
    expect(candidate).toMatchObject({
      pluginKey: ENTRY.pluginKey,
      source: { kind: 'catalog', url: PLUGIN_URL, catalog: { id: EXACT.id, url: CATALOG.url } }
    })
  })

  it('keeps a Git sign-in failure from the preview when the catalogs change afterwards', async () => {
    expect(await update([[EXACT], [BARE, SSH]], failWith(AUTH_ERROR))).toMatchObject({
      code: 'git_auth_failed',
      data: { url: PLUGIN_URL }
    })
  })

  it('refuses before any preview when only other spellings remain', async () => {
    const previewed: string[] = []
    const failure = await update([[BARE, SSH], [EXACT]], async (sourceId) => {
      previewed.push(sourceId)
      return PREVIEW
    })

    expect(previewed).toEqual([])
    expect(failure).toMatchObject({ data: { reason: 'plugin_catalog_registered_twice' } })
  })

  it('names the plugin, not a download, for a preview refusal', async () => {
    expect(await update([[EXACT]])).toMatchObject({
      code: 'plugin_install_failed',
      message: `acme.notes could not be updated from its catalog: ${NOT_LISTED}`
    })
  })

  it('keeps a Git sign-in failure from an install preview', async () => {
    const install = await catalogInstallCandidate(
      HOST,
      catalogs([[EXACT]], failWith(AUTH_ERROR)),
      ENTRY.pluginKey,
      undefined
    ).catch((error: unknown) => error)

    expect(install).toMatchObject({ code: 'git_auth_failed', data: { url: PLUGIN_URL } })
  })
})

const RECOVERY_CASES: [string, PluginMarketplaceSourceState[], string[], boolean, string[][]][] = [
  [
    'keeps the spelling that lists the plugin and removes the rest',
    [BARE, SSH],
    [SSH.id],
    false,
    [
      ['plugin', 'catalog', 'rm', BARE.id],
      ['plugin', 'update', ENTRY.pluginKey]
    ]
  ],
  [
    'keeps the protected catalog when it lists the plugin',
    [BARE, OFFICIAL],
    [BARE.id, OFFICIAL.id],
    false,
    [
      ['plugin', 'catalog', 'rm', BARE.id],
      ['plugin', 'update', ENTRY.pluginKey]
    ]
  ],
  [
    'reinstalls from a listing catalog when the protected one does not list it',
    [BARE, OFFICIAL],
    [BARE.id],
    false,
    [
      ['plugin', 'uninstall', ENTRY.pluginKey],
      ['plugin', 'install', ENTRY.pluginKey, '--catalog', BARE.id]
    ]
  ],
  [
    'reinstalls when two protected catalogs remain',
    [TEAM, OFFICIAL],
    [OFFICIAL.id],
    false,
    [
      ['plugin', 'uninstall', ENTRY.pluginKey],
      ['plugin', 'install', ENTRY.pluginKey, '--catalog', OFFICIAL.id]
    ]
  ],
  ['sends a required plugin to the team admin', [TEAM, OFFICIAL], [OFFICIAL.id], true, []],
  [
    'removes extras without an update when no spelling lists it',
    [BARE, SSH],
    [],
    false,
    [['plugin', 'catalog', 'rm', SSH.id]]
  ]
]

describe('recovery for a catalog registered under several spellings', () => {
  it.each(RECOVERY_CASES)('%s', async (_case, sources, listing, required, commands) => {
    const failure = await catalogRegisteredTwiceError(ENTRY.pluginKey, CATALOG, sources, {
      findPlugin: async (sourceId) => (listing.includes(sourceId) ? {} : null),
      required
    })

    expect(failure).toMatchObject({
      code: 'plugin_install_failed',
      data: { reason: 'plugin_catalog_registered_twice', recoveryCommands: commands }
    })
    expect(failure?.data.nextSteps.join(' ')).not.toContain('orca ')
  })

  it('names the team-managed catalog when only an admin can fix it', async () => {
    const failure = await catalogRegisteredTwiceError(ENTRY.pluginKey, CATALOG, [TEAM, OFFICIAL], {
      findPlugin: async () => null,
      required: true
    })

    expect(failure?.data.nextSteps).toContain(
      `Ask your team admin to drop ${TEAM.id} (${TEAM.source.url}) from the team's plugin catalogs.`
    )
  })
})
