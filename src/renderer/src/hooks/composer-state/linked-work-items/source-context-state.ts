import type { ComposerGroups } from '../composer-groups'
import { useCallback, useMemo, useState } from 'react'
import { getWorkspaceSourceProvider } from '../../../../../shared/new-workspace/workspace-source'
import type { LinkedWorkItemSummary } from '@/lib/workspace/creation/new-workspace'
import { getLinearLinkedWorkItemBranchName } from '@/lib/work-items/linear/linear-linked-work-item'
import {
  type TaskSourceContext,
  buildTaskSourceContextFromRepo,
  normalizeTaskSourceContext
} from '../../../../../shared/work-items/task-source-context'
import { resolveJiraSourceHostId } from '../../../../../shared/jira/jira-source-host'
import {
  normalizeGitHubLinkedWorkItem,
  getGitHubLinkedWorkItemIdentity
} from './source-selection-decisions'
import { getMatchingLinkedTaskSourceContext } from '../composer-decisions'

export function useComposerSourceContextState(
  groups: Pick<
    ComposerGroups,
    'composerTargetStore' | 'initialTargetState' | 'runtimeTargetSelection'
  >
) {
  const { initialLinkedWorkItem, initialName, initialNote, initialTaskSourceContext, projects } =
    groups.composerTargetStore
  const { selectedProjectGroup, setPendingInitialWorkspaceTarget, setRequestedRepoId } =
    groups.initialTargetState
  const {
    folderSourceRepos,
    isProjectGroupTarget,
    repoId,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedRepoIsGit,
    selectedWorkspaceTarget
  } = groups.runtimeTargetSelection
  const setRepoId = useCallback(
    (value: string) => {
      setPendingInitialWorkspaceTarget(null)
      setRequestedRepoId(value)
    },
    [setPendingInitialWorkspaceTarget, setRequestedRepoId]
  )

  const [name, setName] = useState<string>(initialName)
  const [agentPrompt, setAgentPrompt] = useState('')

  const [note, setNote] = useState<string>(initialNote)

  const normalizedInitialLinkedWorkItem = normalizeGitHubLinkedWorkItem(initialLinkedWorkItem)

  const initialLinkedTaskSourceContext = getMatchingLinkedTaskSourceContext(
    normalizedInitialLinkedWorkItem,
    initialTaskSourceContext
  )

  const initialLinkedWorkItemSeed =
    normalizedInitialLinkedWorkItem &&
    getWorkspaceSourceProvider(normalizedInitialLinkedWorkItem) === 'jira' &&
    !initialLinkedTaskSourceContext
      ? null
      : normalizedInitialLinkedWorkItem

  const linkedWorkItemSeedIdentity = getGitHubLinkedWorkItemIdentity(initialLinkedWorkItemSeed)

  const [linkedWorkItem, setLinkedWorkItem] = useState<LinkedWorkItemSummary | null>(
    () => initialLinkedWorkItemSeed
  )

  const initialLinearBranchName = getLinearLinkedWorkItemBranchName(initialLinkedWorkItemSeed)

  const [linkedTaskSourceContext, setLinkedTaskSourceContext] = useState<TaskSourceContext | null>(
    () => initialLinkedTaskSourceContext
  )

  const derivedGitHubTaskSourceContext = useMemo(() => {
    if (
      !linkedWorkItem ||
      getWorkspaceSourceProvider(linkedWorkItem) !== 'github' ||
      !selectedRepo ||
      selectedWorkspaceTarget.status !== 'ready'
    ) {
      return null
    }
    const selectedProject = projects.find(
      (project) => project.id === selectedWorkspaceTarget.target.projectId
    )
    if (selectedProject?.providerIdentity?.provider !== 'github') {
      return null
    }
    return buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: selectedWorkspaceTarget.target.projectId,
      repo: selectedRepo,
      projectHostSetupId: selectedWorkspaceTarget.target.projectHostSetupId,
      providerIdentity: selectedProject.providerIdentity
    })
  }, [linkedWorkItem, projects, selectedRepo, selectedWorkspaceTarget])

  const taskSourceContext = linkedTaskSourceContext ?? derivedGitHubTaskSourceContext

  const selectedRepoGitHubSourceContext = useMemo(() => {
    if (!selectedRepo || !selectedRepoIsGit) {
      return null
    }
    if (taskSourceContext?.provider === 'github') {
      return taskSourceContext
    }
    if (selectedWorkspaceTarget.status === 'ready') {
      const selectedProject = projects.find(
        (project) => project.id === selectedWorkspaceTarget.target.projectId
      )
      return buildTaskSourceContextFromRepo({
        provider: 'github',
        projectId: selectedWorkspaceTarget.target.projectId,
        repo: selectedRepo,
        projectHostSetupId: selectedWorkspaceTarget.target.projectHostSetupId,
        providerIdentity:
          selectedProject?.providerIdentity?.provider === 'github'
            ? selectedProject.providerIdentity
            : null
      })
    }
    return buildTaskSourceContextFromRepo({
      provider: 'github',
      projectId: selectedRepo.id,
      repo: selectedRepo
    })
  }, [projects, selectedRepo, selectedRepoIsGit, selectedWorkspaceTarget, taskSourceContext])

  const smartNameMatterSourceContext = useMemo(() => {
    if (!selectedProjectId) {
      return null
    }
    const sourceRepo = isProjectGroupTarget
      ? (folderSourceRepos.find((repo) => repo.id === repoId) ?? null)
      : selectedRepo
    return normalizeTaskSourceContext({
      provider: 'matter',
      projectId: selectedProjectGroup?.id ?? selectedProjectId,
      hostId: resolveJiraSourceHostId({
        workspaceHostId:
          selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target.hostId : null,
        group: selectedProjectGroup
      }),
      projectHostSetupId: selectedProjectGroup ? null : selectedProjectHostSetupId,
      repoId: sourceRepo?.id ?? null,
      providerIdentity: null,
      accountLabel: null
    })
  }, [
    folderSourceRepos,
    isProjectGroupTarget,
    repoId,
    selectedProjectGroup,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedWorkspaceTarget
  ])
  const smartNameJiraSourceContext = useMemo(() => {
    if (!selectedProjectId) {
      return null
    }
    const sourceRepo = isProjectGroupTarget
      ? (folderSourceRepos.find((repo) => repo.id === repoId) ?? null)
      : selectedRepo
    return normalizeTaskSourceContext({
      provider: 'jira',
      projectId: selectedProjectGroup?.id ?? selectedProjectId,
      hostId: resolveJiraSourceHostId({
        workspaceHostId:
          selectedWorkspaceTarget.status === 'ready' ? selectedWorkspaceTarget.target.hostId : null,
        group: selectedProjectGroup
      }),
      projectHostSetupId: selectedProjectGroup ? null : selectedProjectHostSetupId,
      repoId: sourceRepo?.id ?? null,
      providerIdentity: null,
      accountLabel: null
    })
  }, [
    folderSourceRepos,
    isProjectGroupTarget,
    repoId,
    selectedProjectGroup,
    selectedProjectHostSetupId,
    selectedProjectId,
    selectedRepo,
    selectedWorkspaceTarget
  ])

  return {
    setRepoId,
    name,
    setName,
    agentPrompt,
    setAgentPrompt,
    note,
    setNote,
    initialLinkedWorkItemSeed,
    linkedWorkItemSeedIdentity,
    linkedWorkItem,
    setLinkedWorkItem,
    initialLinearBranchName,
    setLinkedTaskSourceContext,
    taskSourceContext,
    selectedRepoGitHubSourceContext,
    smartNameJiraSourceContext,
    smartNameMatterSourceContext
  }
}
