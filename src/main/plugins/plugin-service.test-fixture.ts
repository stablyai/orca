import { mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fingerprintPluginConsent } from '../../shared/plugins/approval/plugin-consent-fingerprint'
import {
  pluginManifestSchema,
  type PluginManifest
} from '../../shared/plugins/manifest/plugin-manifest'
import { hashPluginTree } from './artifacts/plugin-content-hash'

export type InstalledTestPlugin = {
  pluginKey: string
  rootDir: string
  contentHash: string
  consentFingerprint: string
}

type TestManifestFields = { id: string } & Record<string, unknown>

export function testPluginManifest(manifestFields: TestManifestFields): PluginManifest {
  return pluginManifestSchema.parse({
    manifestVersion: 1,
    publisher: 'samples',
    name: manifestFields.id,
    version: '1.0.0',
    engines: { orca: '>=1.0.0' },
    pluginApi: 1,
    capabilities: [],
    ...manifestFields
  })
}

/** Lays out an installed plugin the way install does: a content-hash directory plus `current`. */
export async function installTestPlugin(
  userDataPath: string,
  manifestFields: TestManifestFields,
  files: Record<string, string>
): Promise<InstalledTestPlugin> {
  const manifest = testPluginManifest(manifestFields)
  const pluginKey = `${manifest.publisher}.${manifest.id}`
  const pluginDir = join(userDataPath, 'plugins', pluginKey)
  await mkdir(pluginDir, { recursive: true })
  const stagingDir = await mkdtemp(join(pluginDir, 'staging-'))
  await writeFile(join(stagingDir, 'orca-plugin.json'), JSON.stringify(manifest))
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(stagingDir, name), content)
  }
  const content = await hashPluginTree(stagingDir)
  if (!content.ok) {
    throw new Error(content.error)
  }
  const rootDir = join(pluginDir, content.hash)
  await rename(stagingDir, rootDir)
  await writeFile(join(pluginDir, 'current'), content.hash)
  return {
    pluginKey,
    rootDir,
    contentHash: content.hash,
    consentFingerprint: fingerprintPluginConsent(manifest, content.hash)
  }
}
