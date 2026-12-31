import {
  getRepoExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import type { ProjectHostSetup } from '../../../../../shared/project/project-types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getActiveSidebarWorkspaceId,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSource } from '../../../../../shared/workspace/creation/workspace-source'
import { isRepoHiddenFromProjects } from '../../../../../shared/project/catalog/hidden-projects'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { getHeaderCreateWorkspaceTarget } from '@/lib/workspace/creation/header-create-workspace-target'
import {
  currentWindowBotClaims,
  currentWindowProjectClaim,
  currentWindowWorkspaceClaims,
  isSecondarySidebarWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'

export type ScopedWindowComposerModalData = {
  initialRepoId?: string
  initialProjectGroupId?: string
  initialWorkspaceTarget?: ReturnType<
    typeof getHeaderCreateWorkspaceTarget
  >['initialWorkspaceTarget']
  lockProject?: boolean
  startsWorkspace?: boolean
  reopenAnyDraft?: boolean
  telemetrySource: WorkspaceSource
}

/** Find the repository registration owned by a project window claim, matching the exact host only. */
export function findProjectWindowRepo(
  repos: readonly Repo[],
  claim: { readonly hostId: ExecutionHostId; readonly repoId: string } | null
): Repo | undefined {
  if (!claim) {
    return undefined
  }
  return repos.find(
    (repo) => repo.id === claim.repoId && getRepoExecutionHostId(repo) === claim.hostId
  )
}

/** Build new-workspace-composer modal data pre-seeded and fixed to the current project window's claimed repo and host. */
export function buildProjectWindowComposerModalData(
  state: {
    readonly repos: readonly Repo[]
    readonly projectHostSetups: readonly ProjectHostSetup[]
  },
  telemetrySource: WorkspaceSource
): ScopedWindowComposerModalData | null {
  const claim = currentWindowProjectClaim()
  if (!claim) {
    return null
  }
  const repo = findProjectWindowRepo(state.repos, claim)
  if (!repo) {
    return {
      initialRepoId: claim.repoId,
      lockProject: true,
      startsWorkspace: true,
      reopenAnyDraft: true,
      telemetrySource
    }
  }
  return {
    initialRepoId: repo.id,
    ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups),
    lockProject: true,
    startsWorkspace: true,
    reopenAnyDraft: true,
    telemetrySource
  }
}

export function openProjectWindowCreateComposer(
  telemetrySource: WorkspaceSource = 'sidebar',
  restoreBrowserFocus = false
): boolean {
  const state = useAppStore.getState()
  const data = buildProjectWindowComposerModalData(state, telemetrySource)
  if (!data) {
    return false
  }
  state.openModal('new-workspace-composer', { ...data, restoreBrowserFocus })
  return true
}

/** Build new-workspace-composer modal data for a workspace window: project defaults to the active workspace's project and remains changeable. */
export function buildWorkspaceWindowComposerModalData(
  state: {
    readonly repos: readonly Repo[]
    readonly projectHostSetups: readonly ProjectHostSetup[]
    readonly folderWorkspaces?: readonly FolderWorkspace[]
    readonly activeWorkspaceKey?: string | null
    readonly activeWorktreeId?: string | null
    readonly activeWorkspaceExecutionHostId?: ExecutionHostId | null
  },
  telemetrySource: WorkspaceSource
): ScopedWindowComposerModalData | null {
  if (!isSecondarySidebarWindow()) {
    return null
  }
  const claims = currentWindowWorkspaceClaims()
  const botClaims = currentWindowBotClaims()
  if (claims.length === 0 && botClaims.length > 0) {
    return null
  }
  const rawActiveKey = getActiveSidebarWorkspaceId(
    state.activeWorkspaceKey ?? null,
    state.activeWorktreeId ?? null
  )
  const rawActiveHostId = normalizeExecutionHostId(state.activeWorkspaceExecutionHostId ?? null)
  const activeIsBotHome =
    rawActiveKey !== null &&
    botClaims.some(
      (claim) =>
        claim.homeWorkspaceKey === rawActiveKey &&
        (!rawActiveHostId || claim.hostId === rawActiveHostId)
    )
  const candidates = [
    ...(!activeIsBotHome && rawActiveKey
      ? [
          {
            workspaceKey: rawActiveKey,
            hostId:
              rawActiveHostId ??
              claims.find((claim) => claim.workspaceKey === rawActiveKey)?.hostId ??
              null
          }
        ]
      : []),
    ...claims
  ]
  const folders = selectFolderWorkspaces(state)
  for (const candidate of candidates) {
    const parsed = parseWorkspaceKey(candidate.workspaceKey)
    if (parsed?.type === 'folder') {
      const folder = folders?.find(
        (entry) =>
          entry.id === parsed.folderWorkspaceId &&
          !entry.isArchived &&
          (!candidate.hostId || getRepoExecutionHostId(entry) === candidate.hostId)
      )
      if (folder?.projectGroupId) {
        return {
          initialProjectGroupId: folder.projectGroupId,
          startsWorkspace: true,
          reopenAnyDraft: true,
          telemetrySource
        }
      }
      continue
    }
    const repoId = getRepoIdFromWorktreeId(candidate.workspaceKey)
    if (!repoId) {
      continue
    }
    const repo =
      (candidate.hostId
        ? findProjectWindowRepo(state.repos, { hostId: candidate.hostId, repoId })
        : undefined) ?? state.repos.find((entry) => entry.id === repoId)
    if (repo && !isRepoHiddenFromProjects(repo)) {
      return {
        initialRepoId: repo.id,
        ...getHeaderCreateWorkspaceTarget(repo, state.repos, state.projectHostSetups),
        startsWorkspace: true,
        reopenAnyDraft: true,
        telemetrySource
      }
    }
  }
  return { startsWorkspace: true, reopenAnyDraft: true, telemetrySource }
}

export function openWorkspaceWindowCreateComposer(
  telemetrySource: WorkspaceSource = 'sidebar',
  restoreBrowserFocus = false
): boolean {
  const state = useAppStore.getState()
  const data = buildWorkspaceWindowComposerModalData(state, telemetrySource)
  if (!data) {
    return false
  }
  state.openModal('new-workspace-composer', { ...data, restoreBrowserFocus })
  return true
}
