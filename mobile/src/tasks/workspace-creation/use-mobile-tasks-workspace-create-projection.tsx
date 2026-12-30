import type { WorkspaceCreationScreen } from './use-workspace-creation'
import { CLOSED_WORKSPACE_FORM, type WorkspaceForm } from './workspace-form'
import type { WorkspaceCreationState } from './use-workspace-creation-state'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { BaseRefSearchResult } from '../../../../src/shared/repository/repo-types'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import type { PickerOption } from '../../components/sheets/PickerModal'
import {
  type WorkspaceAgentChoice,
  workspaceAgentLabel
} from '../../new-workspace/creation/workspace-agent-selection'
import { deriveWorkspaceSshGate } from '../../new-workspace/creation/workspace-ssh-gate'
import { parseSparsePresetDirectories } from '../../new-workspace/creation/sparse-preset-draft'
import { readSparsePresetNameProblem } from '../../../../src/shared/worktree/creation/sparse-preset-draft-rules'
import { resolveComposerBranchSelection } from '../../new-workspace/source-selection/mobile-composer-branch-selection'
import { useCallback, useMemo } from 'react'
import { View } from 'react-native'
import { listedAgentIds } from '../../../../src/shared/agent-launch/picker/agent-launch-picker-listing'
import {
  type ActionableTaskItem,
  workspaceAgentIconId
} from '../mobile-tasks-project-workspace-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import {
  getRepoBadgeColor,
  getTaskRepoDetail
} from '../repositories/mobile-tasks-repository-presentation'
import { useThemedStyles } from '../../theme/themed-styles'
import { taskItemResultKey } from '../item-detail/github-task-identity'
import { taskWorkspaceSuggestedName } from '../task-list/mobile-tasks-options'

const NO_BASE_BRANCH = {
  baseBranch: null,
  branchAutoName: '',
  branchNameOverride: undefined,
  showBaseBranchPicker: false
} satisfies Partial<WorkspaceForm>

export function useMobileTasksWorkspaceCreateProjection(
  model: WorkspaceCreationScreen & WorkspaceCreationState
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const {
    form,
    repoHostLabels,
    repos,
    runtimeTaskSettings,
    setError,
    clearItemFailure,
    setOrcaYamlTrustPrompt,
    setWorkspaceRepoPickerItem,
    updateForm,
    workspaceDetectedAgentIds,
    workspaceRepos,
    workspaceSshConnecting,
    workspaceSshState
  } = model
  const getWorkspaceTargetRepo = useCallback(
    (item: ActionableTaskItem, repoIdOverride?: string): RepoSummary | null => {
      if (item.provider === 'github' || item.provider === 'gitlab') {
        return repos.find((entry) => entry.id === item.source.repoId) ?? null
      }
      if (repoIdOverride) {
        return workspaceRepos.find((entry) => entry.id === repoIdOverride) ?? null
      }
      return workspaceRepos[0] ?? null
    },
    [repos, workspaceRepos]
  )

  const workspaceCreateTargetRepo = useMemo(
    () =>
      form.target ? getWorkspaceTargetRepo(form.target.item, form.target.repoIdOverride) : null,
    [getWorkspaceTargetRepo, form.target]
  )
  const workspaceCreateTargetConnectionId = workspaceCreateTargetRepo?.connectionId ?? null
  const workspaceCreateSshGate = deriveWorkspaceSshGate({
    connectionId: workspaceCreateTargetConnectionId,
    state: workspaceSshState,
    connecting: workspaceSshConnecting
  })
  const workspaceCreateSshStatus = workspaceCreateSshGate.status
  const workspaceCreateRequiresSshConnection = workspaceCreateSshGate.requiresConnection
  const workspaceCreateCanPickRepo =
    (form.target?.item.provider === 'linear' || form.target?.item.provider === 'jira') &&
    workspaceRepos.length > 1
  const workspaceSparseCheckoutAvailable =
    workspaceCreateTargetRepo != null &&
    workspaceCreateTargetRepo.kind !== 'folder' &&
    !workspaceCreateTargetRepo.connectionId
  const workspaceSparseDraftParsed = useMemo(
    () =>
      form.sparseDraft ? parseSparsePresetDirectories(t, form.sparseDraft.directoriesText) : null,
    [t, form.sparseDraft]
  )
  const workspaceSparseDraftName = form.sparseDraft?.name.trim() ?? ''
  const workspaceSparseDraftNameProblem = form.sparseDraft
    ? readSparsePresetNameProblem(
        form.sparseDraft.name,
        form.sparsePresets,
        form.sparseDraft.presetId
      )
    : null
  const workspaceSparseDraftError =
    workspaceSparseDraftNameProblem?.kind === 'required'
      ? t('tasks.workspaceCreateProjection.nameRequired', 'Name is required.')
      : workspaceSparseDraftNameProblem?.kind === 'too-long'
        ? t('tasks.workspaceCreateProjection.nameTooLong', 'Name must be 80 characters or fewer.')
        : workspaceSparseDraftNameProblem?.kind === 'exists'
          ? t('tasks.workspaceCreateProjection.nameAlreadyExists', '"{{name}}" already exists.', {
              name: workspaceSparseDraftNameProblem.name
            })
          : (workspaceSparseDraftParsed?.error ?? null)
  const canSaveWorkspaceSparseDraft =
    form.sparseDraft !== null &&
    workspaceCreateTargetRepo !== null &&
    workspaceSparseCheckoutAvailable &&
    form.sparsePresetsLoaded &&
    !form.sparsePresetsLoading &&
    !form.sparseSaving &&
    !workspaceSparseDraftError &&
    workspaceSparseDraftParsed !== null

  const workspaceAgentOptions = useMemo<PickerOption<WorkspaceAgentChoice>[]>(() => {
    const kept = form.agent && form.agent !== 'blank' ? form.agent : null
    const agents = listedAgentIds({
      detected: workspaceDetectedAgentIds,
      disabled: runtimeTaskSettings.disabledTuiAgents,
      kept
    })
    return [
      ...agents.map((agent) => ({
        value: agent,
        label: workspaceAgentLabel(t, agent),
        subtitle: agent,
        renderIcon: () => <MobileAgentIcon agentId={workspaceAgentIconId(agent)} size={18} />
      })),
      {
        value: 'blank' as const,
        label: workspaceAgentLabel(t, 'blank'),
        subtitle: t('tasks.workspaceCreateProjection.openShell', 'Open a shell'),
        renderIcon: () => <MobileAgentIcon agentId="__blank__" size={18} />
      }
    ]
  }, [runtimeTaskSettings.disabledTuiAgents, t, form.agent, workspaceDetectedAgentIds])
  const workspaceRepoOptions = useMemo<PickerOption<string>[]>(
    () =>
      workspaceRepos.map((repo) => ({
        value: repo.id,
        label: repo.displayName,
        subtitle: getTaskRepoDetail(repo, repoHostLabels),
        renderIcon: () => (
          <View style={[styles.pickerRepoDot, { backgroundColor: getRepoBadgeColor(repo) }]} />
        )
      })),
    [repoHostLabels, workspaceRepos, styles]
  )
  const { jiraIssueKeyCasing } = runtimeTaskSettings
  const openWorkspaceCreate = useCallback(
    (item: ActionableTaskItem, repoIdOverride?: string) => {
      const suggestedName = taskWorkspaceSuggestedName(item, jiraIssueKeyCasing)
      updateForm({
        ...CLOSED_WORKSPACE_FORM,
        target: { item, ...(repoIdOverride ? { repoIdOverride } : {}) },
        name: suggestedName,
        lastAutoName: suggestedName
      })
      setOrcaYamlTrustPrompt(null)
      setError('')
      clearItemFailure(taskItemResultKey(item), 'create')
    },
    [clearItemFailure, jiraIssueKeyCasing]
  )
  const startWorkspaceFor = useCallback(
    (item: ActionableTaskItem): void => {
      // Jira and Linear are not repo-scoped; ask for the target repo instead of choosing the first.
      if ((item.provider === 'linear' || item.provider === 'jira') && workspaceRepos.length > 1) {
        setWorkspaceRepoPickerItem(item)
      } else {
        openWorkspaceCreate(item)
      }
    },
    [openWorkspaceCreate, workspaceRepos]
  )

  const handleWorkspaceNameDraftChange = useCallback(
    (nextName: string): void => {
      const nameWasTyped = form.name !== form.lastAutoName
      const leavesBranchName = form.branchNameOverride && nextName !== form.branchAutoName
      updateForm({
        name: nextName,
        ...(nameWasTyped || !nextName.trim() ? { lastAutoName: '' } : {}),
        ...(leavesBranchName ? { branchAutoName: '', branchNameOverride: undefined } : {})
      })
    },
    [form.branchAutoName, form.branchNameOverride, form.lastAutoName, form.name]
  )

  const selectWorkspaceBaseBranch = useCallback(
    (branch: BaseRefSearchResult): void => {
      const { name, lastAutoName, branchAutoName, branchNameOverride } =
        resolveComposerBranchSelection({
          refName: branch.refName,
          localBranchName: branch.localBranchName,
          currentName: form.name,
          lastAutoName: form.lastAutoName
        })
      updateForm({
        baseBranch: branch,
        branchAutoName,
        branchNameOverride,
        ...(name !== undefined && lastAutoName !== undefined ? { name, lastAutoName } : {}),
        showBaseBranchPicker: false
      })
    },
    [form.lastAutoName, form.name]
  )

  const clearWorkspaceBaseBranch = useCallback((): void => updateForm(NO_BASE_BRANCH), [])
  const changeWorkspaceRepo = useCallback(
    (repoId: string): void =>
      updateForm(({ target }) => ({
        ...(repoId === workspaceCreateTargetRepo?.id ? {} : NO_BASE_BRANCH),
        target: target && { ...target, repoIdOverride: repoId },
        showRepoPicker: false
      })),
    [workspaceCreateTargetRepo]
  )
  return {
    getWorkspaceTargetRepo,
    workspaceCreateTargetRepo,
    workspaceCreateTargetConnectionId,
    workspaceCreateSshGate,
    workspaceCreateSshStatus,
    workspaceCreateRequiresSshConnection,
    workspaceCreateCanPickRepo,
    workspaceSparseCheckoutAvailable,
    workspaceSparseDraftParsed,
    workspaceSparseDraftName,
    workspaceSparseDraftError,
    canSaveWorkspaceSparseDraft,
    workspaceAgentOptions,
    workspaceRepoOptions,
    openWorkspaceCreate,
    startWorkspaceFor,
    handleWorkspaceNameDraftChange,
    selectWorkspaceBaseBranch,
    clearWorkspaceBaseBranch,
    changeWorkspaceRepo
  }
}

export type WorkspaceCreateProjection = ReturnType<typeof useMobileTasksWorkspaceCreateProjection>
