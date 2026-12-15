import type { EditorGet } from '../types/editor-set-get'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GitPushTarget } from '../../../../../../shared/worktree/types'
import { beginRemoteMutationUpstreamRefresh } from '@/components/right-sidebar/source-control/sync/git-status-refresh-ordering'

/** The ahead/behind refresh after a remote operation lands; polls that read Git before it cannot overwrite it. */
export function refreshUpstreamAfterRemoteMutation(
  get: EditorGet,
  {
    runtimeTarget,
    worktreeId,
    worktreePath,
    connectionId,
    pushTarget
  }: {
    runtimeTarget: RuntimeClientTarget
    worktreeId: string
    worktreePath: string
    connectionId?: string
    pushTarget?: GitPushTarget
  }
): Promise<GitUpstreamStatus | null> {
  beginRemoteMutationUpstreamRefresh(worktreeId)
  return get().fetchUpstreamStatus(worktreeId, worktreePath, connectionId, pushTarget, {
    runtimeTarget
  })
}
