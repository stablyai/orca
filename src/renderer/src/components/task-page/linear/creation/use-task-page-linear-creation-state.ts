import type { TaskPageGroups } from '../../task-page-groups'
import { useState, useMemo, useEffect, useSyncExternalStore, type SetStateAction } from 'react'
import {
  useTeamMembers,
  useTeamLabels,
  useTeamStates
} from '@/lib/work-items/linear/useIssueMetadata'
import { useTaskCreationDraftRetention } from '@/components/task-page/creation/use-task-creation-draft-retention'
import { useLinearIssueCreationForm } from './use-linear-issue-creation-form'
import { useNewLinearIssueProjects } from './use-new-linear-issue-projects'
import { useContextualTour } from '@/components/contextual-tours/use-contextual-tour'
import { writeNewLinearProjectDraft } from '../../task-page-draft-storage'
import { defaultScopeSource } from '@/runtime/hosts/selection/default-creation-host'
import { getLinearSourceScope } from '@/store/slices/linear/linear-slice-scope'
import { subscribeProviderRuntimeSessionGeneration } from '@/runtime/hosts/observations/provider-runtime-context'

export function useTaskPageLinearCreationState(
  groups: Pick<
    TaskPageGroups,
    | 'taskPage'
    | 'providerStatus'
    | 'accountScope'
    | 'sourceHosts'
    | 'gitlabPage'
    | 'codeHostDetail'
    | 'newGitHubIssue'
    | 'linearDetail'
    | 'linearProject'
    | 'linearTeams'
  >
) {
  const { settings, activeModal } = groups.taskPage
  const { linearConnected } = groups.providerStatus
  const { selectedLinearWorkspaceId } = groups.accountScope
  const { linearTaskSourceContext } = groups.sourceHosts
  const source = useMemo(
    () => linearTaskSourceContext ?? defaultScopeSource(settings),
    [linearTaskSourceContext, settings]
  )
  const sourceKey = useSyncExternalStore(
    subscribeProviderRuntimeSessionGeneration,
    () => getLinearSourceScope(source).contextKey
  )
  const { gitlabDialogItem } = groups.gitlabPage
  const { dialogWorkItem } = groups.codeHostDetail
  const { newIssueOpen } = groups.newGitHubIssue
  const { selectedLinearIssue } = groups.linearDetail
  const { selectedLinearProject } = groups.linearProject
  const { availableTeams } = groups.linearTeams
  const [newLinearProjectOpen, setNewLinearProjectOpen] = useState(false)
  const [newLinearProjectName, setNewLinearProjectName] = useState('')
  const [newLinearProjectDescription, setNewLinearProjectDescription] = useState('')
  const [newLinearProjectContent, setNewLinearProjectContent] = useState('')
  const [newLinearProjectTeamId, setNewLinearProjectTeamIdState] = useState<string | null>(null)
  const [newLinearProjectLeadId, setNewLinearProjectLeadId] = useState<string | null>(null)
  const [newLinearProjectMemberIds, setNewLinearProjectMemberIds] = useState<string[]>([])
  const [newLinearProjectLabelIds, setNewLinearProjectLabelIds] = useState<string[]>([])
  const [newLinearProjectPriority, setNewLinearProjectPriority] = useState<number>(0)
  const [newLinearProjectStartDate, setNewLinearProjectStartDate] = useState('')
  const [newLinearProjectTargetDate, setNewLinearProjectTargetDate] = useState('')
  const [newLinearProjectSubmitting, setNewLinearProjectSubmitting] = useState(false)
  const newLinearProjectTargetTeam = useMemo(
    () => availableTeams.find((t) => t.id === newLinearProjectTeamId) ?? availableTeams[0] ?? null,
    [availableTeams, newLinearProjectTeamId]
  )
  const newLinearProjectMembers = useTeamMembers(
    newLinearProjectOpen ? (newLinearProjectTargetTeam?.id ?? null) : null,
    source,
    newLinearProjectTargetTeam?.workspaceId
  )
  const newLinearProjectLabels = useTeamLabels(
    newLinearProjectOpen ? (newLinearProjectTargetTeam?.id ?? null) : null,
    source,
    newLinearProjectTargetTeam?.workspaceId
  )
  const setNewLinearProjectTeamId = (id: string | null): void => {
    setNewLinearProjectTeamIdState(id)
    setNewLinearProjectLeadId(null)
    setNewLinearProjectMemberIds([])
    setNewLinearProjectLabelIds([])
  }
  const discardNewLinearProjectDraft = useTaskCreationDraftRetention({
    open: newLinearProjectOpen,
    draft: {
      name: newLinearProjectName,
      description: newLinearProjectDescription,
      content: newLinearProjectContent
    },
    writeDraft: writeNewLinearProjectDraft
  })

  const issueForm = useLinearIssueCreationForm(groups.providerStatus.providerRuntimeContextKey)
  const { newLinearIssueOpen, newLinearIssueStateId, setNewLinearIssueStateId } = issueForm
  const [newLinearIssueTeamId, setNewLinearIssueTeamIdState] = useState<string | null>(null)
  const newLinearIssueTargetTeam = useMemo(
    () => availableTeams.find((t) => t.id === newLinearIssueTeamId) ?? availableTeams[0] ?? null,
    [availableTeams, newLinearIssueTeamId]
  )
  const { newLinearIssueProjects, newLinearIssueProjectsLoading, newLinearIssueProjectsFailed } =
    useNewLinearIssueProjects({
      open: newLinearIssueOpen && linearConnected,
      targetTeam: newLinearIssueTargetTeam,
      selectedLinearWorkspaceId,
      source,
      sourceKey
    })
  const setNewLinearIssueTeamId = (value: SetStateAction<string | null>): void => {
    const id = typeof value === 'function' ? value(newLinearIssueTeamId) : value
    setNewLinearIssueTeamIdState(id)
    setNewLinearIssueStateId(null)
    issueForm.setNewLinearIssueAssigneeId(null)
    const targetTeam = availableTeams.find((team) => team.id === id) ?? availableTeams[0]
    issueForm.setNewLinearIssueProjectId(
      selectedLinearProject?.workspaceId === targetTeam?.workspaceId
        ? (selectedLinearProject?.id ?? null)
        : null
    )
    issueForm.setNewLinearIssueLabelIds([])
  }
  const newLinearStates = useTeamStates(
    linearConnected ? newLinearIssueTargetTeam?.id || null : null,
    source,
    newLinearIssueTargetTeam?.workspaceId
  )
  const newLinearMembers = useTeamMembers(
    linearConnected ? newLinearIssueTargetTeam?.id || null : null,
    source,
    newLinearIssueTargetTeam?.workspaceId
  )
  const newLinearLabels = useTeamLabels(
    linearConnected ? newLinearIssueTargetTeam?.id || null : null,
    source,
    newLinearIssueTargetTeam?.workspaceId
  )
  useEffect(() => {
    // Why: a team switch clears the state, but this effect can first run against the previous
    // team's states and pick one of them. Reset whenever the state is not in the current list.
    // While the new list loads or after it fails, null lets Linear use the team's default.
    if (!newLinearStates.data.some((s) => s.id === newLinearIssueStateId)) {
      const defaultState =
        newLinearStates.data.find((s) => s.isDefault) ??
        newLinearStates.data.find((s) => s.type === 'unstarted') ??
        newLinearStates.data[0]
      setNewLinearIssueStateId(defaultState?.id ?? null)
    }
  }, [newLinearStates.data, newLinearIssueStateId, setNewLinearIssueStateId])
  const [linearConnectOpen, setLinearConnectOpen] = useState(false)
  const [jiraConnectOpen, setJiraConnectOpen] = useState(false)
  useContextualTour(
    'tasks',
    !dialogWorkItem &&
      !gitlabDialogItem &&
      !selectedLinearIssue &&
      !newIssueOpen &&
      !newLinearProjectOpen &&
      !newLinearIssueOpen &&
      !linearConnectOpen &&
      !jiraConnectOpen &&
      activeModal === 'none',
    'tasks_open'
  )
  return {
    connectDialogs: {
      linearConnectOpen,
      setLinearConnectOpen,
      jiraConnectOpen,
      setJiraConnectOpen
    },
    newLinearProject: {
      source,
      sourceKey,
      newLinearProjectOpen,
      setNewLinearProjectOpen,
      newLinearProjectName,
      setNewLinearProjectName,
      newLinearProjectDescription,
      setNewLinearProjectDescription,
      newLinearProjectContent,
      setNewLinearProjectContent,
      setNewLinearProjectTeamId,
      newLinearProjectLeadId,
      setNewLinearProjectLeadId,
      newLinearProjectMemberIds,
      setNewLinearProjectMemberIds,
      newLinearProjectLabelIds,
      setNewLinearProjectLabelIds,
      newLinearProjectPriority,
      setNewLinearProjectPriority,
      newLinearProjectStartDate,
      setNewLinearProjectStartDate,
      newLinearProjectTargetDate,
      setNewLinearProjectTargetDate,
      newLinearProjectSubmitting,
      setNewLinearProjectSubmitting,
      newLinearProjectTargetTeam,
      newLinearProjectMembers,
      newLinearProjectLabels,
      discardNewLinearProjectDraft
    },
    newLinearIssue: {
      ...issueForm,
      resetNewLinearIssue: () => {
        issueForm.resetNewLinearIssue()
        if (newLinearIssueOpen) {
          setNewLinearIssueTeamIdState(null)
        }
      },
      newLinearIssueTeamId,
      setNewLinearIssueTeamId,
      newLinearIssueTargetTeam,
      newLinearIssueProjects,
      newLinearIssueProjectsLoading,
      newLinearIssueProjectsFailed,
      newLinearStates,
      newLinearMembers,
      newLinearLabels
    }
  }
}
