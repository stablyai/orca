import { registerWindowCloseGuard } from '@/app-shell/shutdown/window-close-request-coordinator'
import { hydrateNativeChatComposerDrafts } from '@/components/native-chat/drafts/native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from '@/components/native-chat/drafts/native-chat-composer-draft-persistence'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import type { ConfirmedUnsavedDiscards } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import {
  toSshExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { useAppStore } from '@/store'
import {
  worktreeHostMatchOptions,
  worktreeMatchesHost
} from '@/store/slices/worktrees/listing/worktree-host-ownership'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { runEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import type { SshHostRemoveResolution } from './ssh-host-remove-resolution'

export type ClearSshHostWorkspacesResult = {
  /** Failed IDs prevent reporting the SSH target as fully removed. */
  failedIds: string[]
  cleanupError?: string
}

const CLOSE_WAIT_MS = 2_000
const pending = new Set<Promise<boolean>>()

// Share one grace period across hosts. An unresponsive host or draft store must never veto quit.
async function finishDraftCleanupBeforeClose(): Promise<boolean> {
  await withTimeout(Promise.allSettled(pending), CLOSE_WAIT_MS, [])
  return true
}

function waitForDraftWrites(): Promise<boolean> {
  const writes = hydrateNativeChatComposerDrafts().then(nativeChatComposerDraftWritesSettled)
  return withTimeout(writes, CLOSE_WAIT_MS, false)
}

function collectSshHostWorkspaceDisplayNames(
  state: ReturnType<typeof useAppStore.getState>,
  hostId: ExecutionHostId,
  resolution: SshHostRemoveResolution
): Record<string, string> {
  const worktreesByRepo = selectWorktreesByRepo(state)
  const targetIds = new Set(resolution.workspaceWorktreeIds)
  const displayNames: Record<string, string> = {}
  for (const repoId of resolution.hostRepoIds) {
    const matchOptions = worktreeHostMatchOptions(state, repoId, hostId)
    for (const worktree of worktreesByRepo[repoId] ?? []) {
      if (!targetIds.has(worktree.id)) {
        continue
      }
      const displayName = worktree.displayName?.trim()
      if (displayName && worktreeMatchesHost(worktree, hostId, matchOptions)) {
        displayNames[worktree.id] = displayName
      }
    }
  }
  return displayNames
}

export async function clearSshHostWorkspaces(
  resolution: SshHostRemoveResolution,
  confirmedDiscards?: ConfirmedUnsavedDiscards
): Promise<ClearSshHostWorkspacesResult> {
  const { targetId, hostRepoIds } = resolution
  const hostId = toSshExecutionHostId(targetId)
  const removal = runEnclosingWorktreeRemoval({ hostId }, async () => {
    const { createRemoveProjectBody } = await import('@/store/repos/repo-removal')
    const workspaceDisplayNames = collectSshHostWorkspaceDisplayNames(
      useAppStore.getState(),
      hostId,
      resolution
    )
    const result = window.api.ssh.removeTargetWithProjects({
      id: targetId,
      projectIds: hostRepoIds,
      worktreeIds: resolution.workspaceWorktreeIds,
      workspaceDisplayNames
    })
    const removed = result.then(
      ({ failedIds }) => {
        const ids = new Set(hostRepoIds)
        for (const failed of failedIds) {
          ids.delete(getRepoIdFromWorktreeId(failed))
        }
        return ids
      },
      () => new Set<string>()
    )
    // Capture tabs and drafts before the host's first catalog update. Main finishes even if this window closes.
    const { removeProject } = createRemoveProjectBody(
      useAppStore.setState,
      useAppStore.getState,
      removed
    )
    const cleanup = hostRepoIds.map((id) => removeProject(id, { hostId, confirmedDiscards }))
    const response = await result
    await Promise.all(cleanup)
    if (response.removeError !== undefined) {
      throw new Error(response.removeError)
    }
    return response
  })
  // A target error can follow a committed project deletion. Keep its guard until pending drafts settle.
  const settled = removal.then(waitForDraftWrites, waitForDraftWrites)
  pending.add(settled)
  const unregister = registerWindowCloseGuard(finishDraftCleanupBeforeClose)
  void settled.then(() => {
    pending.delete(settled)
    if (!pending.size) {
      unregister()
    }
  })
  return removal
}
