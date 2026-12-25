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
    if (!store?.getSparsePresets) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    return store.getSparsePresets(repo.id)
  }

  async save(repoSelector: string, args: { id?: string; name: string; directories: string[] }) {
    const store = this.deps.getStore()
    if (!store?.getSparsePresets || !store.saveSparsePreset) {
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
      ? store.getSparsePresets(repo.id).find((preset) => preset.id === args.id)
      : undefined
    return store.saveSparsePreset({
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
    if (!store?.removeSparsePreset) {
      throw new Error('runtime_unavailable')
    }
    const repo = await this.deps.resolveRepo(repoSelector)
    assertWslMoveRepoWritable(store, repo)
    store.removeSparsePreset(repo.id, presetId)
  }
}
