import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../shared/repository/repo-types'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import { assertWslMoveRepoWritable } from '../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'

type RuntimeRepositorySparsePresetDependencies = {
  getStore: () => RuntimeStore | null
  resolveRepo: (selector: string) => Promise<Repo>
}

export class RuntimeRepositorySparsePresets {
  constructor(private readonly deps: RuntimeRepositorySparsePresetDependencies) {}

  async list(repoSelector: string) {
    const store = this.deps.getStore()
    if (!store?.parts?.sparsePresets?.getSparsePresets) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    return store.parts.sparsePresets.getSparsePresets(repo.id)
  }

  async save(repoSelector: string, args: { id?: string; name: string; directories: string[] }) {
    const store = this.deps.getStore()
    if (
      !store?.parts?.sparsePresets?.getSparsePresets ||
      !store.parts?.sparsePresets?.saveSparsePreset
    ) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    const { normalizeSparsePresetDirectories, normalizeSparsePresetName } =
      await import('../../workspaces/creation/sparse-preset-validation')
    const name = normalizeSparsePresetName(args.name)
    const directories = normalizeSparsePresetDirectories(args.directories)
    const now = Date.now()
    const existing = args.id
      ? store.parts.sparsePresets.getSparsePresets(repo.id).find((preset) => preset.id === args.id)
      : undefined
    return store.parts.sparsePresets.saveSparsePreset({
      id: existing?.id ?? randomUUID(),
      repoId: repo.id,
      name,
      directories,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    })
  }

  async remove(repoSelector: string, presetId: string): Promise<void> {
    const store = this.deps.getStore()
    if (!store?.parts?.sparsePresets?.removeSparsePreset) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    store.parts.sparsePresets.removeSparsePreset(repo.id, presetId)
  }
}
