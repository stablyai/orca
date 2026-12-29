import { translate } from '../../i18n/mobile-i18n'
import { legacyBaseRefSearchResult } from '../../../../src/shared/worktree/base-refs/base-ref-search-result'
import type { WorkspaceCreationModel } from './use-workspace-creation'
import type { SparsePreset } from '../../../../src/shared/worktree/create-types'
import { useEffect } from 'react'
import { repoSparsePresetListRead } from '../../new-workspace/creation/mobile-workspace-source-operations'
import { repoBaseRefSearchRead } from '../../source-control/branches/mobile-repo-base-ref-operations'

export function useMobileTasksWorkspaceSourceEffects(model: WorkspaceCreationModel): void {
  const {
    client,
    form,
    tasksSupported,
    updateForm,
    workspaceCreateTargetRepo,
    workspaceSparseCheckoutAvailable
  } = model
  useEffect(() => {
    // A reconnect keeps the form's preset choice; the reload once connected drops it only if the preset is gone.
    if (!tasksSupported || !client) {
      updateForm({ sparsePresetsLoading: false })
      return
    }
    if (!form.target || !workspaceSparseCheckoutAvailable || !workspaceCreateTargetRepo) {
      updateForm({
        sparsePresets: [],
        sparsePresetsLoading: false,
        sparsePresetsLoaded: false,
        sparsePresetsError: '',
        sparsePresetId: null,
        sparseDraft: null
      })
      return
    }

    let stale = false
    updateForm({ sparsePresetsLoading: true, sparsePresetsLoaded: false, sparsePresetsError: '' })
    void repoSparsePresetListRead
      .request(client, { repo: `id:${workspaceCreateTargetRepo.id}` })
      .then((reply) => {
        if (stale) {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the schema requires every member read without a guard (`id`, `name`, `directories`) and drops a row missing one. The cast covers the other three SparsePreset declares non-optional (`repoId`, `createdAt`, `updatedAt`), which the recorded preset does not carry and nothing here reads.
        const presets = repoSparsePresetListRead.interpret(reply) as SparsePreset[]
        updateForm(({ sparsePresetId }) => ({
          sparsePresets: presets,
          sparsePresetsLoaded: true,
          sparsePresetId: presets.some((preset) => preset.id === sparsePresetId)
            ? sparsePresetId
            : null
        }))
      })
      .catch((err) => {
        if (!stale) {
          updateForm({
            sparsePresets: [],
            sparsePresetsLoaded: false,
            sparsePresetId: null,
            sparsePresetsError:
              err instanceof Error
                ? err.message
                : translate(
                    'tasks.workspaceCreationErrors.loadSparsePresetsFailed',
                    'Failed to load sparse presets.'
                  )
          })
        }
      })
      .finally(() => {
        if (!stale) {
          updateForm({ sparsePresetsLoading: false })
        }
      })

    return () => {
      stale = true
    }
  }, [
    client,
    tasksSupported,
    form.target,
    workspaceCreateTargetRepo,
    workspaceSparseCheckoutAvailable
  ])

  useEffect(() => {
    if (
      !client ||
      !tasksSupported ||
      !form.target ||
      !workspaceCreateTargetRepo ||
      !form.showBaseBranchPicker
    ) {
      updateForm({ baseBranchResults: [], baseBranchLoading: false, baseBranchError: '' })
      return
    }
    const query = form.baseBranchQuery.trim()
    if (!query) {
      updateForm({ baseBranchResults: [], baseBranchLoading: false, baseBranchError: '' })
      return
    }

    let stale = false
    updateForm({ baseBranchLoading: true, baseBranchError: '' })
    void repoBaseRefSearchRead
      .request(
        client,
        { repo: `id:${workspaceCreateTargetRepo.id}`, query, limit: 20 },
        { timeoutMs: 30_000 }
      )
      .then((reply) => {
        if (stale) {
          return
        }
        const result = repoBaseRefSearchRead.interpret(reply)
        updateForm({
          baseBranchResults: result.refDetails ?? (result.refs ?? []).map(legacyBaseRefSearchResult)
        })
      })
      .catch((err) => {
        if (!stale) {
          updateForm({
            baseBranchResults: [],
            baseBranchError:
              err instanceof Error
                ? err.message
                : translate(
                    'tasks.workspaceCreationErrors.searchBranchesFailed',
                    'Failed to search branches.'
                  )
          })
        }
      })
      .finally(() => {
        if (!stale) {
          updateForm({ baseBranchLoading: false })
        }
      })

    return () => {
      stale = true
    }
  }, [
    client,
    tasksSupported,
    form.showBaseBranchPicker,
    form.baseBranchQuery,
    form.target,
    workspaceCreateTargetRepo
  ])
}
