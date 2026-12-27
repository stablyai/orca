import type { ProjectRepositoryResolutionModel } from '../project-board/use-mobile-tasks-project-repository-resolution'
import type { GitHubProjectSettings } from '../project-board/github-project-reference'
import {
  approvedCreateSetup,
  persistSetupHookTrustApproval,
  type CreateSetupApproval
} from '../../new-workspace/creation/setup-hook-trust'
import type { OrcaHookTrustPrompt } from '../../components/hook-trust/OrcaHookTrustDrawer'
import { useCallback, useLayoutEffect, useState } from 'react'
import type { TaskResumeState } from '../mobile-tasks-view-state-types'
import type { RepoSummary } from '../mobile-tasks-provider-detail-types'
import { taskSettingsWrite, taskUiStateWrite } from './mobile-task-runtime-operations'
import { patchTaskHydration, type TaskHydration } from './task-queries'
import { replaceEqualDeep, useQueryClient } from '@tanstack/react-query'

export function useMobileTasksClientSettingsActions(model: ProjectRepositoryResolutionModel) {
  const {
    client,
    clientRef,
    repos,
    githubProjectFieldVisibilityScope,
    hostId,
    setGithubPages,
    setGithubProjectHiddenFieldIdsByView,
    setGithubProjectSettings,
    setGithubRepoSlugCache,
    setGithubRepoSources,
    setGithubSourceErrors,
    setGithubSourceFallbacks,
    setGithubCountedTotalPages,
    setItems,
    setOrcaYamlTrustPrompt,
    setSetupPrompt,
    setShowWorkspaceAdvanced,
    setShowWorkspaceAgentPicker,
    setShowWorkspaceBaseBranchPicker,
    setShowWorkspaceCreateRepoPicker,
    setShowWorkspaceSparsePicker,
    setTrustedOrcaHooks,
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
    setWorkspaceDetectedAgentIds,
    setWorkspaceLastAutoName,
    setWorkspaceNameDraft,
    setWorkspaceRepoPickerItem,
    setWorkspaceSparseDraft,
    setWorkspaceSparsePresetId,
    setWorkspaceSparsePresets,
    setWorkspaceSparsePresetsError,
    setWorkspaceSparsePresetsLoaded,
    setWorkspaceSparsePresetsLoading,
    setWorkspaceSparseReloadKey,
    setWorkspaceSparseSaving,
    setWorkspaceSshConnecting,
    setWorkspaceSshState,
    taskResumeRef,
    taskUiReady,
    trustedOrcaHooks
  } = model
  const queryClient = useQueryClient()
  // Each write also lands in the kept hydration, so the next visit opens where this one left.
  const keepSettings = useCallback(
    (settings: Partial<TaskHydration['settings']>) =>
      patchTaskHydration(queryClient, hostId, (kept) => ({
        ...kept,
        settings: { ...kept.settings, ...settings }
      })),
    [hostId, queryClient]
  )
  const keepUi = useCallback(
    (ui: NonNullable<TaskHydration['ui']>) =>
      patchTaskHydration(queryClient, hostId, (kept) => ({ ...kept, ui: { ...kept.ui, ...ui } })),
    [hostId, queryClient]
  )
  const keepLinearWorkspace = useCallback(
    (linearWorkspaceId: string | null) =>
      patchTaskHydration(queryClient, hostId, (kept) => ({ ...kept, linearWorkspaceId })),
    [hostId, queryClient]
  )
  // Commit stale-client guards before task-loading passive effects run.
  const resetGitHubItemsState = useCallback(() => {
    setGithubRepoSources((current) => replaceEqualDeep(current, {}))
    setGithubPages([])
    setGithubCountedTotalPages(null)
    setGithubSourceErrors([])
    setGithubSourceFallbacks([])
  }, [])

  // Reset reused-screen caches during render; passive resets expose the previous host’s rows for a frame.
  const [boundClient, setBoundClient] = useState(client)
  if (boundClient !== client) {
    setBoundClient(client)
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setItems([])
    // react-doctor-disable-next-line react-doctor/no-prop-callback-in-render
    setGithubRepoSlugCache({})
    resetGitHubItemsState()
  }

  useLayoutEffect(() => {
    clientRef.current = client
  }, [client])

  const persistTaskResumeState = useCallback(
    (updates: Partial<TaskResumeState>) => {
      if (!client || !taskUiReady) {
        return
      }
      const next = { ...taskResumeRef.current, ...updates }
      // Restoring a view re-runs its persistence effects; writing back what is already saved could overwrite a newer desktop copy.
      if (replaceEqualDeep(taskResumeRef.current, next) === taskResumeRef.current) {
        return
      }
      taskResumeRef.current = next
      keepUi({ taskResumeState: next })
      void taskUiStateWrite.request(client, { taskResumeState: next }).catch(() => {
        // Task resume persistence is best-effort; keep the current session usable.
      })
    },
    [client, keepUi, taskUiReady]
  )

  const toggleGitHubProjectFieldVisibility = useCallback(
    (fieldId: string) => {
      if (!githubProjectFieldVisibilityScope) {
        return
      }
      setGithubProjectHiddenFieldIdsByView((current) => {
        const hidden = new Set(current[githubProjectFieldVisibilityScope] ?? [])
        if (hidden.has(fieldId)) {
          hidden.delete(fieldId)
        } else {
          hidden.add(fieldId)
        }
        const next = { ...current }
        if (hidden.size === 0) {
          delete next[githubProjectFieldVisibilityScope]
        } else {
          next[githubProjectFieldVisibilityScope] = [...hidden]
        }
        persistTaskResumeState({ githubProjectHiddenFieldIdsByView: next })
        return next
      })
    },
    [githubProjectFieldVisibilityScope, persistTaskResumeState]
  )

  const persistRepoSelection = useCallback(
    (selection: Set<string>, allRepos: RepoSummary[]) => {
      if (!client || !taskUiReady) {
        return
      }
      const nextSelection =
        selection.size === 0 || selection.size === allRepos.length ? null : [...selection]
      keepSettings({ defaultRepoSelection: nextSelection })
      void taskSettingsWrite.request(client, { defaultRepoSelection: nextSelection }).catch(() => {
        // The local repo picker already reflects the choice.
      })
    },
    [client, keepSettings, taskUiReady]
  )

  const persistGitHubProjectSettings = useCallback(
    (nextSettings: GitHubProjectSettings) => {
      setGithubProjectSettings(nextSettings)
      if (!client || !taskUiReady) {
        return
      }
      keepSettings({ githubProjects: nextSettings })
      void taskSettingsWrite.request(client, { githubProjects: nextSettings }).catch(() => {
        // Project selection remains usable in this session.
      })
    },
    [client, keepSettings, taskUiReady]
  )

  const persistSetupHookTrust = useCallback(
    async (
      prompt: Pick<OrcaHookTrustPrompt, 'repoId' | 'contentHash' | 'versionOnly'>,
      alwaysTrust: boolean
    ): Promise<CreateSetupApproval | null> => {
      if (!client) {
        return null
      }
      const trusted = await persistSetupHookTrustApproval({
        client,
        trust: trustedOrcaHooks,
        repos,
        repoId: prompt.repoId,
        contentHash: prompt.contentHash,
        alwaysTrust: alwaysTrust && !prompt.versionOnly,
        saveVersion: alwaysTrust && prompt.versionOnly
      })
      setTrustedOrcaHooks(trusted)
      keepUi({ trustedOrcaHooks: trusted })
      return approvedCreateSetup(repos, prompt, alwaysTrust && !prompt.versionOnly)
    },
    [client, keepUi, repos, trustedOrcaHooks]
  )

  const resetWorkspaceCreateState = useCallback((): void => {
    setWorkspaceRepoPickerItem(null)
    setWorkspaceCreateDraft(null)
    setWorkspaceNameDraft('')
    setWorkspaceLastAutoName('')
    setWorkspaceBranchAutoName('')
    setWorkspaceBranchNameOverride(undefined)
    setWorkspaceBaseBranch(null)
    setWorkspaceBaseBranchQuery('')
    setWorkspaceBaseBranchResults([])
    setWorkspaceBaseBranchLoading(false)
    setWorkspaceBaseBranchError('')
    setWorkspaceSparsePresets([])
    setWorkspaceSparsePresetsLoading(false)
    setWorkspaceSparsePresetsLoaded(false)
    setWorkspaceSparsePresetsError('')
    setWorkspaceSparseReloadKey(0)
    setWorkspaceSparsePresetId(null)
    setWorkspaceSparseDraft(null)
    setWorkspaceSparseSaving(false)
    setWorkspaceAgent(null)
    setWorkspaceAgentOverridden(false)
    setWorkspaceDetectedAgentIds(null)
    setWorkspaceSshState(null)
    setWorkspaceSshConnecting(false)
    setShowWorkspaceAgentPicker(false)
    setShowWorkspaceCreateRepoPicker(false)
    setShowWorkspaceAdvanced(false)
    setShowWorkspaceBaseBranchPicker(false)
    setShowWorkspaceSparsePicker(false)
    setSetupPrompt(null)
    setOrcaYamlTrustPrompt(null)
  }, [])
  return {
    ...model,
    keepLinearWorkspace,
    keepSettings,
    resetGitHubItemsState,
    boundClient,
    persistTaskResumeState,
    toggleGitHubProjectFieldVisibility,
    persistRepoSelection,
    persistGitHubProjectSettings,
    persistSetupHookTrust,
    resetWorkspaceCreateState
  }
}

export type ClientSettingsActionsModel = ReturnType<typeof useMobileTasksClientSettingsActions>
