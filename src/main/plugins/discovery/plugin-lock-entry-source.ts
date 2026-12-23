import type { PluginLockfile } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { pluginSourceLabel } from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginHostListEntry } from '../../../shared/plugins/plugin-list-entry'

type PluginLockEntry = PluginLockfile['plugins'][string]

export function lockEntrySource(
  lockEntry: PluginLockEntry | undefined
): Pick<PluginHostListEntry, 'source'> {
  if (!lockEntry) {
    return {}
  }
  return {
    source: {
      kind: lockEntry.source.kind,
      reference:
        lockEntry.source.kind === 'local-path'
          ? lockEntry.source.path
          : lockEntry.source.kind === 'git'
            ? lockEntry.source.url
            : lockEntry.source.kind === 'marketplace'
              ? pluginSourceLabel(lockEntry.source.plugin)
              : `bundled:${lockEntry.source.bundleId}`,
      ...(lockEntry.source.kind === 'git'
        ? { url: lockEntry.source.url }
        : lockEntry.source.kind === 'marketplace'
          ? {
              url: lockEntry.source.plugin.url,
              ...(lockEntry.source.plugin.path ? { path: lockEntry.source.plugin.path } : {}),
              ...(lockEntry.authorRepository
                ? { authorRepository: lockEntry.authorRepository }
                : {})
            }
          : {}),
      resolvedCommit: lockEntry.resolvedCommit,
      contentHash: lockEntry.contentHash,
      ...(lockEntry.source.kind === 'marketplace'
        ? {
            marketplace: {
              reference: lockEntry.source.marketplace.url,
              ref: lockEntry.source.marketplace.ref,
              resolvedCommit: lockEntry.source.marketplace.resolvedCommit
            }
          }
        : {})
    }
  }
}
