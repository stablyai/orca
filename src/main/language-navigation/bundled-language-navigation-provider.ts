import { join } from 'node:path'
import { ORCAD_LANGUAGE_PLUGIN_ROOT } from '../../shared/remote-runtime/orcad-distribution/orcad-typescript-plugin-artifacts'
import {
  parsePluginManifest,
  qualifiedPluginKey
} from '../../shared/plugins/manifest/plugin-manifest'
import { resolveOrcadInstallRootAsync } from '../orcad/host-runtime/orcad-app-paths'
import {
  readBundledPluginIndex,
  resolveBundlePath
} from '../plugins/bootstrap/plugin-bundled-bootstrap'
import { readPluginManifestText } from '../plugins/artifacts/plugin-manifest-file'
import { resolveContainedPluginArtifact } from '../plugins/artifacts/plugin-contained-artifact'
import { PluginContentVerifier } from '../plugins/artifacts/plugin-content-integrity'
import type { LanguageNavigationService } from './language-navigation-service'

const verifier = new PluginContentVerifier()
type Provider = Parameters<LanguageNavigationService['query']>[0]['provider']

export async function resolveBundledLanguageNavigationProvider(
  id: string,
  version: string
): Promise<Provider | null> {
  const [pluginKey, contributionId, extra] = id.split('/')
  if (!pluginKey || !contributionId || extra !== undefined) {
    return null
  }
  const bundledRoot = join(await resolveOrcadInstallRootAsync(), ORCAD_LANGUAGE_PLUGIN_ROOT)
  const { plugins } = await readBundledPluginIndex(bundledRoot)
  const entry = plugins.find((plugin) => plugin.pluginKey === pluginKey)
  if (!entry) {
    return null
  }
  const rootDir = await resolveBundlePath(bundledRoot, entry.path)
  const parsed = parsePluginManifest(JSON.parse(await readPluginManifestText(rootDir)))
  if (
    !parsed.ok ||
    parsed.manifest.publisher === undefined ||
    qualifiedPluginKey({ publisher: parsed.manifest.publisher, id: parsed.manifest.id }) !==
      pluginKey ||
    parsed.manifest.version !== version
  ) {
    return null
  }
  const contribution = parsed.manifest.contributes.languageServers.find(
    (server) => server.id === contributionId
  )
  if (!contribution) {
    return null
  }
  const command = await resolveContainedPluginArtifact(rootDir, contribution.command)
  return {
    id,
    revision: entry.contentHash,
    command,
    args: contribution.args ?? [],
    documents: contribution.documents,
    diagnostics: contribution.diagnostics,
    verifyBeforeSpawn: () =>
      verifier.verifyNow({ pluginKey, rootDir, contentHash: entry.contentHash })
  }
}
