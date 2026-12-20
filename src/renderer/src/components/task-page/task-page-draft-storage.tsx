import type { TaskPageRepoSourceState } from '@/components/task-page/task-page-cache-selectors'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import { sameGitHubOwnerRepo } from '@/components/github/IssueSourceIndicator'
import {
  type NewLinearProjectDraft,
  isTaskCreationDraftContentful,
  type NewLinearIssueDraft,
  type NewJiraIssueDraft
} from '@/store/slices/task-creation/task-creation-drafts'
import { useAppStore } from '@/store/index'
export const hasDivergentSources = (
  s: TaskPageRepoSourceState
): s is TaskPageRepoSourceState & {
  sources: {
    issues: GitHubOwnerRepo
    prs: GitHubOwnerRepo
  }
} => !!s.sources?.issues && !!s.sources.prs && !sameGitHubOwnerRepo(s.sources.issues, s.sources.prs)

// Why: raw candidate divergence keeps the toggle visible after selecting upstream.
export const hasUpstreamCandidateDivergence = (
  s: TaskPageRepoSourceState
): s is TaskPageRepoSourceState & {
  sources: {
    originCandidate: GitHubOwnerRepo
    upstreamCandidate: GitHubOwnerRepo
  }
} =>
  !!s.sources?.originCandidate &&
  !!s.sources.upstreamCandidate &&
  !sameGitHubOwnerRepo(s.sources.originCandidate, s.sources.upstreamCandidate)
export function writeNewLinearProjectDraft(draft: NewLinearProjectDraft | null): void {
  const state = useAppStore.getState()
  if (draft && isTaskCreationDraftContentful(draft)) {
    state.setNewLinearProjectDraft(draft)
  } else {
    state.clearNewLinearProjectDraft()
  }
}
export function writeNewLinearIssueDraft(
  draft: NewLinearIssueDraft | null,
  expected?: NewLinearIssueDraft
): void {
  const state = useAppStore.getState()
  if (expected && state.newLinearIssueDraft !== expected) {
    return
  }
  // Why: an erased body is explicit intent even with no title/body text; completion clears via null.
  if (
    draft &&
    (draft.bodyTouched || isTaskCreationDraftContentful({ title: draft.title, body: draft.body }))
  ) {
    state.setNewLinearIssueDraft(draft)
  } else {
    state.clearNewLinearIssueDraft()
  }
}
export function writeNewJiraIssueDraft(draft: NewJiraIssueDraft | null): void {
  const state = useAppStore.getState()
  if (draft && isTaskCreationDraftContentful(draft)) {
    state.setNewJiraIssueDraft(draft)
  } else {
    state.clearNewJiraIssueDraft()
  }
}
