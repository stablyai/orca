import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { PluginLockfile } from '#shared/plugins/installation/plugin-install-lockfile'
import { pluginSourceLabel } from '#shared/plugins/catalog/plugin-marketplace'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'

type PluginLockEntry = PluginLockfile['plugins'][string]
type PluginHostSource = NonNullable<PluginHostListEntry['source']>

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
        ? ({ url: lockEntry.source.url } satisfies AddedReplyField<PluginHostSource, 'url'>)
        : lockEntry.source.kind === 'marketplace'
          ? ({
              url: lockEntry.source.plugin.url,
              ...(lockEntry.source.plugin.path
                ? ({ path: lockEntry.source.plugin.path } satisfies AddedReplyField<
                    PluginHostSource,
                    'path'
                  >)
                : {}),
              ...(lockEntry.authorRepository
                ? ({ authorRepository: lockEntry.authorRepository } satisfies AddedReplyField<
                    PluginHostSource,
                    'authorRepository'
                  >)
                : {})
            } satisfies Pick<PluginHostSource, 'path' | 'authorRepository'> &
              AddedReplyField<PluginHostSource, 'url'>)
          : {}),
      resolvedCommit: lockEntry.resolvedCommit,
      contentHash: lockEntry.contentHash,
      ...(lockEntry.source.kind === 'marketplace'
        ? ({
            marketplace: {
              reference: lockEntry.source.marketplace.url,
              ref: lockEntry.source.marketplace.ref,
              resolvedCommit: lockEntry.source.marketplace.resolvedCommit
            }
          } satisfies AddedReplyField<PluginHostSource, 'marketplace'>)
        : {})
    }
  }
}
