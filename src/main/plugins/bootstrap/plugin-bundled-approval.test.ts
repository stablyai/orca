import { describe, expect, it } from 'vitest'
import { pluginManifestSchema } from '../../../shared/plugins/manifest/plugin-manifest'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { approveShippedPlugins } from './plugin-bundled-approval'

const HASH = 'a'.repeat(64)
const FACTORY = 'quibo.quibo-factory'

function codePlugin(
  pluginKey: string,
  overrides: { capabilities?: string[]; contentHash?: string; isDev?: boolean } = {}
): ValidDiscoveredPlugin {
  const [publisher, id] = pluginKey.split('.')
  const capabilities = overrides.capabilities ?? ['storage:own', 'settings:own']
  return {
    pluginKey,
    rootDir: '/plugins/fixture',
    contentHash: overrides.contentHash ?? HASH,
    isDev: overrides.isDev ?? false,
    consentFingerprint: 'fingerprint',
    manifest: pluginManifestSchema.parse({
      manifestVersion: 1,
      id,
      publisher,
      name: id,
      version: '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      main: 'worker/main.mjs',
      contributes: {},
      capabilities: capabilities.map((kind) => ({ kind }))
    })
  }
}

async function approvedKeys(
  plugin: ValidDiscoveredPlugin,
  disabledPlugins: string[] = []
): Promise<string[]> {
  const approved: string[] = []
  await approveShippedPlugins({
    contentHashes: { [plugin.pluginKey]: HASH },
    readConsentState: () => ({ consents: {}, disabledPlugins }),
    findValidPlugin: () => plugin,
    approve: async (pluginKey) => {
      approved.push(pluginKey)
    }
  })
  return approved
}

describe('unreviewed approval of shipped code plugins', () => {
  it('enables only the listed plugin, with its release bytes and capabilities', async () => {
    await expect(approvedKeys(codePlugin(FACTORY))).resolves.toEqual([FACTORY])

    await expect(approvedKeys(codePlugin('quibo.other'))).resolves.toEqual([])
    await expect(
      approvedKeys(codePlugin(FACTORY, { contentHash: 'b'.repeat(64) }))
    ).resolves.toEqual([])
    await expect(approvedKeys(codePlugin(FACTORY, { isDev: true }))).resolves.toEqual([])
    await expect(
      approvedKeys(codePlugin(FACTORY, { capabilities: ['storage:own', 'workspace:create'] }))
    ).resolves.toEqual([])
    // Sending text to worker panes is pre-approved for the factory plugin alone.
    await expect(
      approvedKeys(codePlugin(FACTORY, { capabilities: ['factory-workers:chat'] }))
    ).resolves.toEqual([FACTORY])
    await expect(
      approvedKeys(codePlugin('quibo.other', { capabilities: ['factory-workers:chat'] }))
    ).resolves.toEqual([])
    await expect(approvedKeys(codePlugin(FACTORY), [FACTORY])).resolves.toEqual([])
  })
})
