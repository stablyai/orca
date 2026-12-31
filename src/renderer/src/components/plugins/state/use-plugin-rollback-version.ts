import { useEffect, useState } from 'react'
import type { PluginHostListEntry } from '#shared/plugins/plugin-list-entry'

/** The version "Roll back" would restore, read when asked; null while loading or when there is none. */
export function usePluginRollbackVersion(plugin: PluginHostListEntry | null): string | null {
  const pluginKey = plugin?.source?.kind === 'marketplace' ? plugin.pluginKey : null
  const revision = plugin?.source?.contentHash
  const [loaded, setLoaded] = useState<{
    pluginKey: string
    revision: string | undefined
    version: string | null
  } | null>(null)

  useEffect(() => {
    if (!pluginKey) {
      return
    }
    let stale = false
    window.api.plugins
      .getRollbackVersion({ pluginKey })
      .then((version) => {
        if (!stale) {
          setLoaded({ pluginKey, revision, version })
        }
      })
      .catch((cause: unknown) => {
        console.warn('[plugins] rollback version read failed:', cause)
      })
    return () => {
      stale = true
    }
  }, [pluginKey, revision])

  return loaded?.pluginKey === pluginKey && loaded.revision === revision ? loaded.version : null
}
