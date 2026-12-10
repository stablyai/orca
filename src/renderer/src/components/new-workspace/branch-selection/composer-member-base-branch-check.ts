import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { searchRuntimeRepoBaseRefs } from '@/runtime/source-control/references/runtime-repo-client'
import { findUnknownMemberBaseBranches } from './member-base-branch-validation'

/** Checks member overrides against each member repo on the selected host. */
export function findUnknownComposerMemberBaseBranches(
  projectId: string | null | undefined,
  overrides: Readonly<Record<string, string>>,
  hostId: string
): Promise<Set<string>> {
  const state = useAppStore.getState()
  const members = state.projects.find((entry) => entry.id === projectId)?.members ?? []
  return findUnknownMemberBaseBranches({
    members: members.filter((member) => member.kind === 'git'),
    overrides,
    resolveHostId: (repoId) => {
      const rows = state.repos.filter(
        (repo) => repo.id === repoId && getRepoExecutionHostId(repo) === hostId
      )
      return rows.length === 1 ? getRepoExecutionHostId(rows[0]) : null
    },
    search: searchRuntimeRepoBaseRefs
  })
}
