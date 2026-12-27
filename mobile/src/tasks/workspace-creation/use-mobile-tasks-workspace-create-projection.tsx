import type { WorkspaceCreationScreen } from './use-workspace-creation'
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
import { taskWorkspaceSuggestedName } from '../task-list/mobile-tasks-options'

export function useMobileTasksWorkspaceCreateProjection(
  model: WorkspaceCreationScreen & WorkspaceCreationState
) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const {
    repoHostLabels,
    repos,
    runtimeTaskSettings,
    setError,
    setOrcaYamlTrustPrompt,
    setShowWorkspaceAdvanced,
    setShowWorkspaceAgentPicker,
    setShowWorkspaceBaseBranchPicker,
    setShowWorkspaceCreateRepoPicker,
    setShowWorkspaceSparsePicker,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    setWorkspaceBaseBranch,
    setWorkspaceBaseBranchError,
    setWorkspaceBaseBranchLoading,
    setWorkspaceBaseBranchQuery,
    setWorkspaceBaseBranchResults,
    setWorkspaceBranchAutoName,
    setWorkspaceBranchNameOverride,
    setWorkspaceCreateDraft,
    setWorkspaceLastAutoName,
    setWorkspaceNameDraft,
    setWorkspaceSparseDraft,
    setWorkspaceSparsePresetId,
    setWorkspaceSparsePresets,
    setWorkspaceSparsePresetsError,
    setWorkspaceSparsePresetsLoaded,
    setWorkspaceSparseReloadKey,
    setWorkspaceSparseSaving,
    workspaceAgent,
    workspaceBranchAutoName,
    workspaceBranchNameOverride,
    workspaceCreateDraft,
    workspaceDetectedAgentIds,
    workspaceLastAutoName,
    workspaceNameDraft,
    workspaceRepos,
    workspaceSparseDraft,
    workspaceSparsePresets,
    workspaceSparsePresetsLoaded,
    workspaceSparsePresetsLoading,
    workspaceSparseSaving,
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
      workspaceCreateDraft
        ? getWorkspaceTargetRepo(workspaceCreateDraft.item, workspaceCreateDraft.repoIdOverride)
        : null,
    [getWorkspaceTargetRepo, workspaceCreateDraft]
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
    (workspaceCreateDraft?.item.provider === 'linear' ||
      workspaceCreateDraft?.item.provider === 'jira') &&
    workspaceRepos.length > 1
  const workspaceSparseCheckoutAvailable =
    workspaceCreateTargetRepo != null &&
    workspaceCreateTargetRepo.kind !== 'folder' &&
    !workspaceCreateTargetRepo.connectionId
  const workspaceSparseDraftParsed = useMemo(
    () =>
      workspaceSparseDraft
        ? parseSparsePresetDirectories(t, workspaceSparseDraft.directoriesText)
        : null,
    [t, workspaceSparseDraft]
  )
  const workspaceSparseDraftName = workspaceSparseDraft?.name.trim() ?? ''
  const workspaceSparseDraftNameProblem = workspaceSparseDraft
    ? readSparsePresetNameProblem(
        workspaceSparseDraft.name,
        workspaceSparsePresets,
        workspaceSparseDraft.presetId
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
    workspaceSparseDraft !== null &&
    workspaceCreateTargetRepo !== null &&
    workspaceSparseCheckoutAvailable &&
    workspaceSparsePresetsLoaded &&
    !workspaceSparsePresetsLoading &&
    !workspaceSparseSaving &&
    !workspaceSparseDraftError &&
    workspaceSparseDraftParsed !== null

  const workspaceAgentOptions = useMemo<PickerOption<WorkspaceAgentChoice>[]>(() => {
    const kept = workspaceAgent && workspaceAgent !== 'blank' ? workspaceAgent : null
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
  }, [runtimeTaskSettings.disabledTuiAgents, t, workspaceAgent, workspaceDetectedAgentIds])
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
  const openWorkspaceCreate = useCallback((item: ActionableTaskItem, repoIdOverride?: string) => {
    const suggestedName = taskWorkspaceSuggestedName(item)
    setWorkspaceCreateDraft({ item, ...(repoIdOverride ? { repoIdOverride } : {}) })
    setWorkspaceNameDraft(suggestedName)
    setWorkspaceLastAutoName(suggestedName)
    setWorkspaceBranchAutoName('')
    setWorkspaceBranchNameOverride(undefined)
    setWorkspaceBaseBranch(null)
    setWorkspaceBaseBranchQuery('')
    setWorkspaceBaseBranchResults([])
    setWorkspaceBaseBranchLoading(false)
    setWorkspaceBaseBranchError('')
    setWorkspaceSparsePresetId(null)
    setWorkspaceSparsePresets([])
    setWorkspaceSparsePresetsLoaded(false)
    setWorkspaceSparsePresetsError('')
    setWorkspaceSparseReloadKey(0)
    setWorkspaceSparseDraft(null)
    setWorkspaceSparseSaving(false)
    setWorkspaceAgentOverridden(false)
    setWorkspaceAgent(null)
    setOrcaYamlTrustPrompt(null)
    setShowWorkspaceAgentPicker(false)
    setShowWorkspaceCreateRepoPicker(false)
    setShowWorkspaceAdvanced(false)
    setShowWorkspaceBaseBranchPicker(false)
    setShowWorkspaceSparsePicker(false)
    setError('')
  }, [])

  const handleWorkspaceNameDraftChange = useCallback(
    (nextName: string): void => {
      if (!nextName.trim()) {
        setWorkspaceLastAutoName('')
      } else if (workspaceNameDraft !== workspaceLastAutoName) {
        setWorkspaceLastAutoName('')
      }
      if (workspaceBranchNameOverride && nextName !== workspaceBranchAutoName) {
        setWorkspaceBranchNameOverride(undefined)
        setWorkspaceBranchAutoName('')
      }
      setWorkspaceNameDraft(nextName)
    },
    [
      workspaceBranchAutoName,
      workspaceBranchNameOverride,
      workspaceLastAutoName,
      workspaceNameDraft
    ]
  )

  const selectWorkspaceBaseBranch = useCallback(
    (branch: BaseRefSearchResult): void => {
      const selection = resolveComposerBranchSelection({
        refName: branch.refName,
        localBranchName: branch.localBranchName,
        currentName: workspaceNameDraft,
        lastAutoName: workspaceLastAutoName
      })
      setWorkspaceBaseBranch(branch)
      setWorkspaceBranchAutoName(selection.branchAutoName)
      setWorkspaceBranchNameOverride(selection.branchNameOverride)
      if (selection.name !== undefined && selection.lastAutoName !== undefined) {
        setWorkspaceNameDraft(selection.name)
        setWorkspaceLastAutoName(selection.lastAutoName)
      }
      setShowWorkspaceBaseBranchPicker(false)
    },
    [workspaceLastAutoName, workspaceNameDraft]
  )

  const clearWorkspaceBaseBranch = useCallback((): void => {
    setWorkspaceBaseBranch(null)
    setWorkspaceBranchAutoName('')
    setWorkspaceBranchNameOverride(undefined)
    setShowWorkspaceBaseBranchPicker(false)
  }, [])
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
    handleWorkspaceNameDraftChange,
    selectWorkspaceBaseBranch,
    clearWorkspaceBaseBranch
  }
}

export type WorkspaceCreateProjection = ReturnType<typeof useMobileTasksWorkspaceCreateProjection>
