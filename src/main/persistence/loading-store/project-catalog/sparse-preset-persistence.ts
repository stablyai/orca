import type { SparsePreset } from '../../../../shared/worktree/create-types'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'

type SparsePresetRuntime = Pick<StoreRuntimeState, 'state'>

export class SparsePresetPersistence {
  constructor(
    private readonly runtime: SparsePresetRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  getSparsePresets(repoId: string): SparsePreset[] {
    return [...(this.runtime.state.sparsePresetsByRepo[repoId] ?? [])].sort((left, right) =>
      left.name.localeCompare(right.name)
    )
  }

  saveSparsePreset(preset: SparsePreset): SparsePreset {
    const existing = this.runtime.state.sparsePresetsByRepo[preset.repoId] ?? []
    const index = existing.findIndex((entry) => entry.id === preset.id)
    this.runtime.state.sparsePresetsByRepo[preset.repoId] =
      index === -1
        ? [...existing, preset]
        : existing.map((entry, entryIndex) => (entryIndex === index ? preset : entry))
    this.scheduling.scheduleSave(['sparsePresetsByRepo'])
    return preset
  }

  removeSparsePreset(repoId: string, presetId: string): void {
    const existing = this.runtime.state.sparsePresetsByRepo[repoId] ?? []
    this.runtime.state.sparsePresetsByRepo[repoId] = existing.filter(
      (entry) => entry.id !== presetId
    )
    this.scheduling.scheduleSave(['sparsePresetsByRepo'])
  }
}
