import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { useAppStore } from '@/store/index'
import { findRepoForHost } from '@/store/repos/repo-host-identity'
import { searchRuntimeRepoBaseRefs } from '@/runtime/source-control/references/runtime-repo-client'
import { findUnknownMemberBaseBranches } from './member-base-branch-validation'

/** Checks member overrides against each member repo on the selected host, else the focused one. */
export function findUnknownComposerMemberBaseBranches(
  projectId: string | null | undefined,
  overrides: Readonly<Record<string, string>>,
  hostId?: string | null
): Promise<Set<string>> {
  const state = useAppStore.getState()
  const members = state.projects.find((entry) => entry.id === projectId)?.members ?? []
  return findUnknownMemberBaseBranches({
    members: members.filter((member) => member.kind === 'git'),
    overrides,
    resolveHostId: (repoId) => {
      const repo = findRepoForHost(state.repos, repoId, { hostId, settings: state.settings })
      return repo ? getRepoExecutionHostId(repo) : null
    },
    search: searchRuntimeRepoBaseRefs
  })
}
