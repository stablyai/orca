import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { WorkspaceCreateProjectionModel as WorkspaceSourceEffectsModel } from '../project-board/use-mobile-tasks-workspace-create-projection'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import { useCallback, useEffect } from 'react'
import { sortSparsePresetsByName } from '../mobile-tasks-project-workspace-types'
import {
  repoSparsePresetSaveRun,
  sshRepoStateRead
} from '../../new-workspace/creation/mobile-workspace-source-operations'

export function useMobileTasksWorkspaceSparseActions(model: WorkspaceSourceEffectsModel) {
  const {
    canSaveWorkspaceSparseDraft,
    client,
    setShowWorkspaceSparsePicker,
    setWorkspaceSparseDraft,
    setWorkspaceSparsePresetId,
    setWorkspaceSparsePresets,
    setWorkspaceSparsePresetsError,
    setWorkspaceSparsePresetsLoaded,
    setWorkspaceSparseSaving,
    setWorkspaceSshConnecting,
    setWorkspaceSshState,
    tasksSupported,
    workspaceCreateDraft,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo,
    workspaceSparseCheckoutAvailable,
    workspaceSparseDraft,
    workspaceSparseDraftName,
    workspaceSparseDraftParsed,
    workspaceSparsePresetId,
    workspaceSparsePresetsLoaded,
    workspaceSparsePresetsLoading
  } = model
  const startNewWorkspaceSparsePreset = useCallback(() => {
    if (
      !workspaceSparseCheckoutAvailable ||
      !workspaceSparsePresetsLoaded ||
      workspaceSparsePresetsLoading
    ) {
      return
    }
    setWorkspaceSparseDraft({ mode: 'new', name: '', directoriesText: '' })
    setShowWorkspaceSparsePicker(false)
  }, [
    workspaceSparseCheckoutAvailable,
    workspaceSparsePresetsLoaded,
    workspaceSparsePresetsLoading
  ])

  const startEditWorkspaceSparsePreset = useCallback(
    (preset: SparsePreset) => {
      if (
        !workspaceSparseCheckoutAvailable ||
        !workspaceSparsePresetsLoaded ||
        workspaceSparsePresetsLoading
      ) {
        return
      }
      setWorkspaceSparseDraft({
        mode: 'edit',
        presetId: preset.id,
        name: preset.name,
        directoriesText: preset.directories.join('\n')
      })
      setShowWorkspaceSparsePicker(false)
    },
    [workspaceSparseCheckoutAvailable, workspaceSparsePresetsLoaded, workspaceSparsePresetsLoading]
  )

  const saveWorkspaceSparsePreset = useCallback(async (): Promise<void> => {
    if (
      !client ||
      !tasksSupported ||
      !workspaceCreateTargetRepo ||
      !workspaceSparseDraft ||
      !workspaceSparseDraftParsed ||
      !canSaveWorkspaceSparseDraft
    ) {
      return
    }
    setWorkspaceSparseSaving(true)
    setWorkspaceSparsePresetsError('')
    try {
      const reply = await repoSparsePresetSaveRun.request(client, {
        repo: `id:${workspaceCreateTargetRepo.id}`,
        ...(workspaceSparseDraft.presetId ? { id: workspaceSparseDraft.presetId } : {}),
        name: workspaceSparseDraftName,
        directories: workspaceSparseDraftParsed.directories
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires the preset's `id`, `name` and `directories` — everything the drawer sorts, lowercases or joins — and types the rest; `repoId`, `createdAt` and `updatedAt` are declared non-optional by SparsePreset but absent from the recorded preset, so defaulting them here would put numbers in the drawer's state the host never sent.
      const saved = repoSparsePresetSaveRun.interpret(reply) as SparsePreset | undefined
      if (!saved) {
        throw new Error(
          translate(
            'tasks.workspaceCreationErrors.saveSparsePresetFailed',
            'Failed to save sparse preset.'
          )
        )
      }
      setWorkspaceSparsePresets((current) => {
        const withoutSaved = current.filter((preset) => preset.id !== saved.id)
        return sortSparsePresetsByName([...withoutSaved, saved])
      })
      setWorkspaceSparsePresetsLoaded(true)
      if (workspaceSparseDraft.mode === 'new' || workspaceSparsePresetId === saved.id) {
        setWorkspaceSparsePresetId(saved.id)
      }
      setWorkspaceSparseDraft(null)
    } catch (err) {
      triggerError()
      setWorkspaceSparsePresetsError(
        err instanceof Error
          ? err.message
          : translate(
              'tasks.workspaceCreationErrors.saveSparsePresetFailed',
              'Failed to save sparse preset.'
            )
      )
    } finally {
      setWorkspaceSparseSaving(false)
    }
  }, [
    canSaveWorkspaceSparseDraft,
    client,
    tasksSupported,
    workspaceCreateTargetRepo,
    workspaceSparseDraft,
    workspaceSparseDraftName,
    workspaceSparseDraftParsed,
    workspaceSparsePresetId
  ])

  useEffect(() => {
    if (!tasksSupported || !client || !workspaceCreateDraft || !workspaceCreateTargetConnectionId) {
      setWorkspaceSshState(null)
      setWorkspaceSshConnecting(false)
      return
    }

    let stale = false
    void sshRepoStateRead
      .request(client, { targetId: workspaceCreateTargetConnectionId })
      .then((reply) => {
        if (stale) {
          return
        }
        const state = sshRepoStateRead.interpret(reply) ?? null
        setWorkspaceSshState(
          state ?? {
            targetId: workspaceCreateTargetConnectionId,
            status: 'disconnected',
            error: null,
            reconnectAttempt: 0
          }
        )
      })
      .catch((err) => {
        if (!stale) {
          setWorkspaceSshState({
            targetId: workspaceCreateTargetConnectionId,
            status: 'error',
            error:
              err instanceof Error
                ? err.message
                : translate(
                    'newWorkspace.errors.sshStateReadFailed',
                    'Failed to read SSH connection state.'
                  ),
            reconnectAttempt: 0
          })
        }
      })

    return () => {
      stale = true
    }
  }, [client, tasksSupported, workspaceCreateDraft, workspaceCreateTargetConnectionId])
  return {
    ...model,
    startNewWorkspaceSparsePreset,
    startEditWorkspaceSparsePreset,
    saveWorkspaceSparsePreset
  }
}

export type WorkspaceSparseActionsModel = ReturnType<typeof useMobileTasksWorkspaceSparseActions>
