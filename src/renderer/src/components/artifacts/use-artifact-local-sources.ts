import { useEffect, useState } from 'react'
import type { ArtifactListItem, ArtifactLocalSources } from '#shared/artifacts/artifacts'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

const LOCAL_RUNTIME = { kind: 'local' } as const
const NO_SOURCES: ArtifactLocalSources = {}

/** Files on this computer the listed artifacts were published from, reread whenever the list changes. */
export function useArtifactLocalSources(
  accountIdentity: string | null,
  artifacts: readonly ArtifactListItem[]
): ArtifactLocalSources {
  const [loaded, setLoaded] = useState<{ identity: string; sources: ArtifactLocalSources } | null>(
    null
  )

  useEffect(() => {
    // A browser has no file manager to reveal the host's files in.
    if (!accountIdentity || artifacts.length === 0 || isWebClientLocation()) {
      return
    }
    let current = true
    void callRuntimeRpc(LOCAL_RUNTIME, 'artifacts.listLocalSources', {})
      .then((result) => {
        if (current && result.status === 'ok') {
          setLoaded({ identity: accountIdentity, sources: result.value })
        }
      })
      .catch((error: unknown) => console.error('Failed to load artifact source files:', error))
    return () => {
      current = false
    }
  }, [accountIdentity, artifacts])

  return loaded && loaded.identity === accountIdentity ? loaded.sources : NO_SOURCES
}
