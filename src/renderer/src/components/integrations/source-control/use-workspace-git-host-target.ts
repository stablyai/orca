import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { tryResolveGitOperationTarget } from '@/store/slices/editor/git/git-operation-target'
import { getLocalWorkspacePreflightContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { isWslPreflightContext } from '@/runtime/hosts/preflight/local-preflight-context-cache'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'

/** The host whose gh runs this workspace's git, for signing that gh in. None for direct SSH, where
 *  Orca runs no gh login, or a local WSL workspace, whose git uses the distro's own gh. */
export function useWorkspaceGitHostTarget(
  worktreeId: string | null,
  connectionId: string | null | undefined
): RuntimeClientTarget | null {
  const key = useAppStore((s) => {
    const target = worktreeId ? tryResolveGitOperationTarget(s, worktreeId) : null
    if (!target) {
      return null
    }
    if (target.kind === 'environment') {
      return `env:${target.environmentId}`
    }
    return isWslPreflightContext(getLocalWorkspacePreflightContext(s, worktreeId)) ? null : 'local'
  })
  return useMemo(() => {
    if (!key || (key === 'local' && connectionId)) {
      return null
    }
    return key === 'local'
      ? { kind: 'local' }
      : { kind: 'environment', environmentId: key.slice(4) }
  }, [key, connectionId])
}
