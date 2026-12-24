import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { splitQualifiedPluginKey } from '../../../shared/plugins/catalog/plugin-marketplace'
import { readPluginManifestText } from '../artifacts/plugin-manifest-file'
import { readPluginLockfile } from './plugin-install-lockfile-store'

/** Who names the install: a listing's exact key, or a publisher derived from the source. */
export type PluginInstallIdentity = { pluginKey: string } | { publisher: string }

export function identityPublisher(identity: PluginInstallIdentity): string {
  return 'pluginKey' in identity
    ? (splitQualifiedPluginKey(identity.pluginKey)?.publisher ?? '')
    : identity.publisher
}

/** Publisher of an existing install from the same source, so reinstalling keeps its key. */
export async function installedPublisherFor(
  pluginsDir: string,
  sameSource: (source: PluginLockEntry['source']) => boolean
): Promise<string | null> {
  const entries = Object.values((await readPluginLockfile(pluginsDir)).plugins)
  const entry = entries.find((candidate) => sameSource(candidate.source))
  return entry ? (splitQualifiedPluginKey(entry.pluginKey)?.publisher ?? null) : null
}

export async function declaredPublisher(rootDir: string): Promise<string | undefined> {
  try {
    const raw: unknown = JSON.parse(await readPluginManifestText(rootDir))
    const publisher =
      typeof raw === 'object' && raw !== null && 'publisher' in raw ? raw.publisher : undefined
    return typeof publisher === 'string' ? publisher : undefined
  } catch {
    // Why undefined: staging reports the unreadable manifest with its real error.
    return undefined
  }
}
