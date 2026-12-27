import { useEffect, useState } from 'react'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { resolveAddRepoRuntimeTarget } from '../host-selection/add-repo-runtime-owner'

const TYPED_PATH_SETTLE_MS = 300

/** Root of the repository around `parentPath` on the host that will create the project; null when unknown. */
export function useEnclosingGitRepo(
  parentPath: string,
  runtimeEnvironmentId: string | null | undefined
): string | null {
  const [found, setFound] = useState<{ key: string; rootPath: string } | null>(null)
  const key = `${runtimeEnvironmentId ?? ''}\n${parentPath}`

  useEffect(() => {
    if (!parentPath) {
      return
    }
    let stale = false
    // A host path is typed one character at a time, and each check starts Git.
    const timer = setTimeout(() => {
      void callRuntimeRpc(
        resolveAddRepoRuntimeTarget(runtimeEnvironmentId),
        'repo.enclosingGitRepo',
        { parentPath },
        { timeoutMs: 15_000 }
      )
        .then(({ rootPath }) => {
          if (!stale && rootPath) {
            setFound({ key, rootPath })
          }
        })
        // An older or unreachable host only loses the note; creation reports its own errors.
        .catch(() => undefined)
    }, TYPED_PATH_SETTLE_MS)
    return () => {
      stale = true
      clearTimeout(timer)
      // The folder can change on disk before this path is asked about again.
      setFound(null)
    }
  }, [key, parentPath, runtimeEnvironmentId])

  return found?.key === key ? found.rootPath : null
}
