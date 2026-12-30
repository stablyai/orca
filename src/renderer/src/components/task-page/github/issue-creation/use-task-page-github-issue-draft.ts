import type { TaskPageGroups } from '../../task-page-groups'
import { useState, useMemo, useEffect } from 'react'
import type { GitHubAssignableUser } from '../../../../../../shared/github/pull-requests/pull-request-types'
import { getGitHubRepoRoutingTarget } from '@/lib/work-items/github/github-source-runtime-context'
import { useRepoLabels, useRepoAssignees } from '@/lib/work-items/github/useGitHubRepoMetadata'
import {
  resolveVanishedNewIssueRepoReset,
  isNewIssueDraftContentful
} from '@/components/task-page/task-page-new-issue-draft'
import { effectiveIssueSource } from '@/components/github/IssueSourceSelector'
import { getTaskPageRepoSourceContext } from '../../../../lib/work-items/task-repo-source-context'
import { appStoreActions } from '@/store/actions'
export function useTaskPageGitHubIssueDraft(
  groups: Pick<TaskPageGroups, 'taskPage' | 'repoCatalog' | 'repoScope'>
) {
  const { settings } = groups.taskPage
  const { repos } = groups.repoCatalog
  const { selectedRepos } = groups.repoScope
  const [newIssueOpen, setNewIssueOpen] = useState(false)
  const [newIssueTitle, setNewIssueTitle] = useState('')
  const [newIssueBody, setNewIssueBody] = useState('')
  const [newIssueLabels, setNewIssueLabels] = useState<string[]>([])
  const [newIssueAssignees, setNewIssueAssignees] = useState<GitHubAssignableUser[]>([])
  const [newIssueSubmitting, setNewIssueSubmitting] = useState(false)
  const [newIssueRepoId, setNewIssueRepoId] = useState<string | null>(null)
  // Read the session draft imperatively so per-keystroke recovery writes cannot rerender all of Tasks.
  const setNewIssueDraft = appStoreActions.setNewIssueDraft
  const clearNewIssueDraft = appStoreActions.clearNewIssueDraft

  // Why: fall back to the first selected repo if the chosen id drops from the selection mid-dialog, so submit always has a valid target.
  const newIssueTargetRepo = useMemo(
    () => selectedRepos.find((r) => r.id === newIssueRepoId) ?? selectedRepos[0] ?? null,
    [selectedRepos, newIssueRepoId]
  )
  const newIssueSourceContext = useMemo(
    () => getTaskPageRepoSourceContext(newIssueTargetRepo, 'github'),
    [newIssueTargetRepo]
  )
  const newIssueRuntimeTarget = useMemo(() => {
    if (!newIssueTargetRepo?.id) {
      return null
    }
    const target = getGitHubRepoRoutingTarget(
      { repos: [newIssueTargetRepo], settings },
      newIssueTargetRepo.id,
      newIssueSourceContext
    )
    if (target.kind !== 'environment') {
      return null
    }
    return repos.some((repo) => repo.id === newIssueTargetRepo.id) ? target : null
  }, [newIssueSourceContext, newIssueTargetRepo, repos, settings])
  const newIssueRepoLabels = useRepoLabels(
    newIssueOpen ? (newIssueTargetRepo?.path ?? null) : null,
    newIssueOpen ? (newIssueTargetRepo?.id ?? null) : null,
    // Mounted by the New issue click, so it may start a stopped WSL distro.
    { target: newIssueOpen ? newIssueRuntimeTarget : null, wakeWslDistro: true }
  )
  const newIssueRepoAssignees = useRepoAssignees(
    newIssueOpen ? (newIssueTargetRepo?.path ?? null) : null,
    newIssueOpen ? (newIssueTargetRepo?.id ?? null) : null,
    // Mounted by the New issue click, so it may start a stopped WSL distro.
    { target: newIssueOpen ? newIssueRuntimeTarget : null, wakeWslDistro: true }
  )

  // Clear only vanished repo targets; reacting to every target change would also wipe restored drafts.
  useEffect(() => {
    const reset = resolveVanishedNewIssueRepoReset(
      newIssueRepoId,
      selectedRepos.map((r) => r.id)
    )
    if (!reset) {
      return
    }
    setNewIssueLabels([])
    setNewIssueAssignees([])
    setNewIssueRepoId(reset.repoId)
  }, [newIssueRepoId, selectedRepos])

  const newIssueSource = effectiveIssueSource(newIssueTargetRepo?.issueSourcePreference)
  // Persist only contentful open drafts so dismissal preserves input without pinning an untouched form.
  useEffect(() => {
    if (!newIssueOpen) {
      return
    }
    if (
      isNewIssueDraftContentful({
        title: newIssueTitle,
        body: newIssueBody,
        labels: newIssueLabels,
        assignees: newIssueAssignees
      })
    ) {
      setNewIssueDraft({
        title: newIssueTitle,
        body: newIssueBody,
        labels: newIssueLabels,
        assignees: newIssueAssignees,
        repoId: newIssueRepoId,
        issueSource: newIssueSource
      })
    } else {
      clearNewIssueDraft()
    }
  }, [
    newIssueOpen,
    newIssueTitle,
    newIssueBody,
    newIssueLabels,
    newIssueAssignees,
    newIssueRepoId,
    newIssueSource,
    setNewIssueDraft,
    clearNewIssueDraft
  ])
  return {
    newIssueOpen,
    setNewIssueOpen,
    newIssueTitle,
    setNewIssueTitle,
    newIssueBody,
    setNewIssueBody,
    newIssueLabels,
    setNewIssueLabels,
    newIssueAssignees,
    setNewIssueAssignees,
    newIssueSubmitting,
    setNewIssueSubmitting,
    newIssueRepoId,
    setNewIssueRepoId,
    setNewIssueDraft,
    clearNewIssueDraft,
    newIssueTargetRepo,
    newIssueSourceContext,
    newIssueRuntimeTarget,
    newIssueRepoLabels,
    newIssueRepoAssignees
  }
}
