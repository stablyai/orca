import { translate } from '../../i18n/mobile-i18n'
import { triggerError } from '../../platform/haptics/haptics'
import type { WorkspaceCreationModel } from './use-workspace-creation'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import { useCallback, useEffect } from 'react'
import { sortSparsePresetsByName } from '../mobile-tasks-project-workspace-types'
import {
  repoSparsePresetSaveRun,
  sshRepoStateRead
} from '../../new-workspace/creation/mobile-workspace-source-operations'

export function useMobileTasksWorkspaceSparseActions(model: WorkspaceCreationModel) {
  const {
    canSaveWorkspaceSparseDraft,
    client,
    form,
    setWorkspaceSshConnecting,
    setWorkspaceSshState,
    tasksSupported,
    updateForm,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo,
    workspaceSparseCheckoutAvailable,
    workspaceSparseDraftName,
    workspaceSparseDraftParsed
  } = model
  const { sparseDraft, sparsePresetId, sparsePresetsLoaded, sparsePresetsLoading } = form
  const startNewWorkspaceSparsePreset = useCallback(() => {
    if (!workspaceSparseCheckoutAvailable || !sparsePresetsLoaded || sparsePresetsLoading) {
      return
    }
    updateForm({
      sparseDraft: { mode: 'new', name: '', directoriesText: '' },
      showSparsePicker: false
    })
  }, [workspaceSparseCheckoutAvailable, sparsePresetsLoaded, sparsePresetsLoading])

  const startEditWorkspaceSparsePreset = useCallback(
    (preset: SparsePreset) => {
      if (!workspaceSparseCheckoutAvailable || !sparsePresetsLoaded || sparsePresetsLoading) {
        return
      }
      updateForm({
        sparseDraft: {
          mode: 'edit',
          presetId: preset.id,
          name: preset.name,
          directoriesText: preset.directories.join('\n')
        },
        showSparsePicker: false
      })
    },
    [workspaceSparseCheckoutAvailable, sparsePresetsLoaded, sparsePresetsLoading]
  )

  const saveWorkspaceSparsePreset = useCallback(async (): Promise<void> => {
    if (
      !client ||
      !tasksSupported ||
      !workspaceCreateTargetRepo ||
      !sparseDraft ||
      !workspaceSparseDraftParsed ||
      !canSaveWorkspaceSparseDraft
    ) {
      return
    }
    updateForm({ sparseSaving: true, sparsePresetsError: '' })
    try {
      const reply = await repoSparsePresetSaveRun.request(client, {
        repo: `id:${workspaceCreateTargetRepo.id}`,
        ...(sparseDraft.presetId ? { id: sparseDraft.presetId } : {}),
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
      updateForm(({ sparsePresets }) => ({
        sparsePresets: sortSparsePresetsByName([
          ...sparsePresets.filter((preset) => preset.id !== saved.id),
          saved
        ]),
        sparsePresetsLoaded: true,
        ...(sparseDraft.mode === 'new' || sparsePresetId === saved.id
          ? { sparsePresetId: saved.id }
          : {}),
        sparseDraft: null
      }))
    } catch (err) {
      triggerError()
      updateForm({
        sparsePresetsError:
          err instanceof Error
            ? err.message
            : translate(
                'tasks.workspaceCreationErrors.saveSparsePresetFailed',
                'Failed to save sparse preset.'
              )
      })
    } finally {
      updateForm({ sparseSaving: false })
    }
  }, [
    canSaveWorkspaceSparseDraft,
    client,
    tasksSupported,
    workspaceCreateTargetRepo,
    sparseDraft,
    workspaceSparseDraftName,
    workspaceSparseDraftParsed,
    sparsePresetId
  ])

  useEffect(() => {
    if (!tasksSupported || !client || !form.target || !workspaceCreateTargetConnectionId) {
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
  }, [client, tasksSupported, form.target, workspaceCreateTargetConnectionId])
  return {
    startNewWorkspaceSparsePreset,
    startEditWorkspaceSparsePreset,
    saveWorkspaceSparsePreset
  }
}
