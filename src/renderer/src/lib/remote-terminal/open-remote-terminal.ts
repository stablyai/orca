import { toast } from 'sonner'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { createWebRuntimeSessionTerminalOnHost } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'

type RemoteTerminalState = Pick<
  AppState,
  'repos' | 'worktreesByRepo' | 'folderWorkspaces' | 'lastVisitedAtByWorktreeId'
>

/** The server's most recently used workspace (Git worktree or folder), where its new terminal opens. */
export function pickRemoteTerminalWorkspace(
  state: RemoteTerminalState,
  environmentId: string
): string | null {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const candidates: { id: string; lastActivityAt?: number }[] = []
  for (const repo of state.repos) {
    if (getRepoExecutionHostId(repo) === hostId) {
      const worktrees = selectWorktreesByRepo(state)[repo.id] ?? []
      candidates.push(...worktrees.filter((worktree) => !worktree.isArchived))
    }
  }
  for (const folder of selectFolderWorkspaces(state) ?? []) {
    if (!folder.isArchived && folder.executionHostId === hostId) {
      candidates.push({ id: folderWorkspaceKey(folder.id), lastActivityAt: folder.lastActivityAt })
    }
  }
  // A visit in this session beats the persisted activity time, which a visit doesn't move.
  let best: { id: string; usedAt: number } | null = null
  for (const { id, lastActivityAt } of candidates) {
    const usedAt =
      getWorktreeVisitTimestamp(state.lastVisitedAtByWorktreeId, { id, hostId }) ??
      lastActivityAt ??
      0
    if (!best || usedAt > best.usedAt) {
      best = { id, usedAt }
    }
  }
  return best?.id ?? null
}

/** Shows the server's workspace and opens a focused terminal in it, as New Terminal does there. */
export async function openRemoteTerminal(environmentId: string): Promise<void> {
  const state = useAppStore.getState()
  const name = state.runtimeEnvironments.find((env) => env.id === environmentId)?.name
  const worktreeId = pickRemoteTerminalWorkspace(state, environmentId)
  const noWorkspace = (): void => {
    toast.error(
      translate(
        'remoteTerminal.noWorkspace',
        'Open a workspace on {{server}} first, then try again.',
        { server: name ?? environmentId }
      )
    )
  }
  if (!worktreeId) {
    noWorkspace()
    return
  }
  const outcome = activateAndRevealWorkspaceWithOutcome(worktreeId, {
    executionHostId: toRuntimeExecutionHostId(environmentId)
  })
  // A refused workspace (gone, or a folder whose path is blocked) gets no terminal.
  if ('refused' in outcome) {
    if (!outcome.refused.failureNotified) {
      noWorkspace()
    }
    return
  }
  const latest = useAppStore.getState()
  const targetGroupId =
    latest.activeGroupIdByWorktree[worktreeId] ?? latest.groupsByWorktree[worktreeId]?.[0]?.id
  await createWebRuntimeSessionTerminalOnHost(
    { worktreeId, environmentId, targetGroupId, activate: true },
    { userAct: true }
  )
}
