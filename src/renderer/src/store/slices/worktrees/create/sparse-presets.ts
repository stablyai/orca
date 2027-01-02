import type { StateCreator } from 'zustand'
import { toast } from 'sonner'
import type { AppState } from '../../../types'
import type { SparsePreset } from '#shared/worktree/create-types'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { SparsePresetFailure } from '#shared/worktree/creation/sparse-preset-failure'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import {
  getRepoHostIdentityForParts,
  type HostScopedRepoKey,
  type RepoHostTarget
} from '#shared/repository/repo-host-identity'
import {
  listRuntimeSparsePresets,
  removeRuntimeSparsePreset,
  saveRuntimeSparsePreset
} from '../../../../runtime/sparse-presets/runtime-sparse-presets-client'

const ERROR_TOAST_DURATION = 60_000

function sparsePresetFailureMessage(failure: SparsePresetFailure): string {
  switch (failure.errorCode) {
    case 'name_required':
      return translate('sparsePreset.nameRequired', 'Name is required.')
    case 'name_too_long':
      return translate('sparsePreset.nameTooLong', 'Name must be 80 characters or fewer.')
    case 'directories_required':
      return translate('auto.lib.sparse.preset.draft.efc05d1820', 'Add at least one directory.')
    case 'directories_invalid':
      return translate(
        'auto.lib.sparse.preset.draft.5915a0a1f6',
        'Use repo-relative directories, not root, absolute paths, or parent segments.'
      )
    default:
      return failure.error
  }
}

type SparsePresetsLoadStatus = 'idle' | 'loading' | 'loaded' | 'error'

export type SparsePresetsSlice = {
  /** Keyed by sparsePresetCacheKey. Missing means unfetched; [] means fetched with no presets. */
  sparsePresetsByRepo: Record<string, SparsePreset[]>
  /** Per-repo fetch guard so missing preset buckets keep their loading meaning. */
  sparsePresetsLoadingByRepo: Record<string, boolean>
  sparsePresetsLoadStatusByRepo: Record<string, SparsePresetsLoadStatus>
  sparsePresetsErrorByRepo: Record<string, string | undefined>
  fetchSparsePresets: (repoId: string, hostId: ExecutionHostId) => Promise<void>
  refreshLocalSparsePresets: (repoId: string) => Promise<void>
  saveSparsePreset: (args: {
    repoId: string
    hostId: ExecutionHostId
    id?: string
    name: string
    directories: string[]
  }) => Promise<SparsePreset | null>
  removeSparsePreset: (args: {
    repoId: string
    hostId: ExecutionHostId
    presetId: string
  }) => Promise<void>
}

type SparsePresetsMaps = Pick<
  AppState,
  | 'sparsePresetsByRepo'
  | 'sparsePresetsLoadingByRepo'
  | 'sparsePresetsLoadStatusByRepo'
  | 'sparsePresetsErrorByRepo'
>

// Why: a paired server owns its presets; local and SSH repos share this app's bare-id store.
export function sparsePresetCacheKey(repoId: string, hostId: ExecutionHostId): HostScopedRepoKey {
  const onServer = parseExecutionHostId(hostId)?.kind === 'runtime'
  return getRepoHostIdentityForParts(repoId, onServer ? hostId : LOCAL_EXECUTION_HOST_ID)
}

// Repo removal prunes all four lazy preset maps; return only changed maps to preserve unrelated selectors.
export function omitSparsePresetsForRepos(
  s: SparsePresetsMaps & Pick<AppState, 'repos'>,
  remainingRepos: readonly RepoHostTarget[]
): Partial<AppState> {
  const keyOf = (repo: RepoHostTarget): HostScopedRepoKey =>
    sparsePresetCacheKey(repo.id, getRepoExecutionHostId(repo))
  const remaining = new Set(remainingRepos.map(keyOf))
  const removed = new Set(s.repos.map(keyOf).filter((key) => !remaining.has(key)))
  if (removed.size === 0) {
    return {}
  }
  const omit = <T>(obj: Record<string, T>): Record<string, T> => {
    let changed = false
    const out = { ...obj }
    for (const key of removed) {
      if (key in out) {
        delete out[key]
        changed = true
      }
    }
    return changed ? out : obj
  }
  const result: Partial<AppState> = {}
  const byRepo = omit(s.sparsePresetsByRepo)
  if (byRepo !== s.sparsePresetsByRepo) {
    result.sparsePresetsByRepo = byRepo
  }
  const loading = omit(s.sparsePresetsLoadingByRepo)
  if (loading !== s.sparsePresetsLoadingByRepo) {
    result.sparsePresetsLoadingByRepo = loading
  }
  const status = omit(s.sparsePresetsLoadStatusByRepo)
  if (status !== s.sparsePresetsLoadStatusByRepo) {
    result.sparsePresetsLoadStatusByRepo = status
  }
  const error = omit(s.sparsePresetsErrorByRepo)
  if (error !== s.sparsePresetsErrorByRepo) {
    result.sparsePresetsErrorByRepo = error
  }
  return result
}

export const createSparsePresetsSlice: StateCreator<AppState, [], [], SparsePresetsSlice> = (
  set,
  get
) => ({
  sparsePresetsByRepo: {},
  sparsePresetsLoadingByRepo: {},
  sparsePresetsLoadStatusByRepo: {},
  sparsePresetsErrorByRepo: {},

  fetchSparsePresets: async (repoId, hostId) => {
    const key = sparsePresetCacheKey(repoId, hostId)
    const state = get()
    if (state.sparsePresetsByRepo[key] !== undefined || state.sparsePresetsLoadingByRepo[key]) {
      return
    }
    set((s) => ({
      sparsePresetsLoadingByRepo: { ...s.sparsePresetsLoadingByRepo, [key]: true },
      sparsePresetsLoadStatusByRepo: { ...s.sparsePresetsLoadStatusByRepo, [key]: 'loading' },
      sparsePresetsErrorByRepo: { ...s.sparsePresetsErrorByRepo, [key]: undefined }
    }))
    try {
      const presets = await listRuntimeSparsePresets(hostId, repoId)
      set((s) => ({
        sparsePresetsByRepo: { ...s.sparsePresetsByRepo, [key]: presets },
        sparsePresetsLoadingByRepo: { ...s.sparsePresetsLoadingByRepo, [key]: false },
        sparsePresetsLoadStatusByRepo: { ...s.sparsePresetsLoadStatusByRepo, [key]: 'loaded' },
        sparsePresetsErrorByRepo: { ...s.sparsePresetsErrorByRepo, [key]: undefined }
      }))
    } catch (err) {
      const message = readIpcErrorDetail(err) ?? String(err)
      set((s) => ({
        sparsePresetsLoadingByRepo: { ...s.sparsePresetsLoadingByRepo, [key]: false },
        sparsePresetsLoadStatusByRepo: { ...s.sparsePresetsLoadStatusByRepo, [key]: 'error' },
        sparsePresetsErrorByRepo: { ...s.sparsePresetsErrorByRepo, [key]: message }
      }))
      console.error(`Failed to fetch sparse presets for repo ${repoId}:`, err)
    }
  },

  refreshLocalSparsePresets: async (repoId) => {
    const key = sparsePresetCacheKey(repoId, LOCAL_EXECUTION_HOST_ID)
    const state = get()
    if (state.sparsePresetsByRepo[key] === undefined && !state.sparsePresetsLoadingByRepo[key]) {
      return
    }
    try {
      const presets = await listRuntimeSparsePresets(LOCAL_EXECUTION_HOST_ID, repoId)
      set((s) =>
        s.sparsePresetsByRepo[key] === undefined
          ? s
          : { sparsePresetsByRepo: { ...s.sparsePresetsByRepo, [key]: presets } }
      )
    } catch (err) {
      console.error(`Failed to refresh sparse presets for repo ${repoId}:`, err)
    }
  },

  saveSparsePreset: async (args) => {
    const { hostId, ...preset } = args
    const key = sparsePresetCacheKey(preset.repoId, hostId)
    try {
      if (get().sparsePresetsByRepo[key] === undefined) {
        // Why: a saved preset alone is not an authoritative repo bucket; load
        // existing presets first so we do not hide them behind a one-item cache.
        await get().fetchSparsePresets(preset.repoId, hostId)
        if (get().sparsePresetsByRepo[key] === undefined) {
          toast.error(
            args.id
              ? translate('auto.store.slices.sparse.presets.811be06b57', 'Failed to update preset')
              : translate('auto.store.slices.sparse.presets.c96b770172', 'Failed to save preset'),
            {
              description: translate(
                'auto.store.slices.sparse.presets.ef13e994e6',
                'Presets must load before saving.'
              ),
              duration: ERROR_TOAST_DURATION
            }
          )
          return null
        }
      }
      const saved = await saveRuntimeSparsePreset(hostId, preset)
      if ('errorCode' in saved) {
        throw new Error(sparsePresetFailureMessage(saved))
      }
      set((s) => {
        const existing = s.sparsePresetsByRepo[key]
        if (existing === undefined) {
          return s
        }
        const without = existing.filter((preset) => preset.id !== saved.id)
        return {
          sparsePresetsByRepo: {
            ...s.sparsePresetsByRepo,
            [key]: [...without, saved].sort((left, right) => left.name.localeCompare(right.name))
          }
        }
      })
      toast.success(
        args.id
          ? translate('auto.store.slices.sparse.presets.e10f097822', 'Preset updated')
          : translate('auto.store.slices.sparse.presets.0696d13e56', 'Preset saved'),
        { description: saved.name }
      )
      return saved
    } catch (err) {
      toast.error(
        args.id
          ? translate('auto.store.slices.sparse.presets.811be06b57', 'Failed to update preset')
          : translate('auto.store.slices.sparse.presets.c96b770172', 'Failed to save preset'),
        {
          description: readIpcErrorDetail(err) ?? String(err),
          duration: ERROR_TOAST_DURATION
        }
      )
      return null
    }
  },

  removeSparsePreset: async ({ repoId, hostId, presetId }) => {
    const key = sparsePresetCacheKey(repoId, hostId)
    const previous = get().sparsePresetsByRepo[key] ?? []
    // Why: optimistic local update keeps the popover responsive — toast handles
    // the failure path by restoring state.
    set((s) => ({
      sparsePresetsByRepo: {
        ...s.sparsePresetsByRepo,
        [key]: previous.filter((preset) => preset.id !== presetId)
      }
    }))
    try {
      await removeRuntimeSparsePreset(hostId, { repoId, presetId })
      toast.success(translate('auto.store.slices.sparse.presets.ee434d7941', 'Preset removed'))
    } catch (err) {
      const removed = previous.find((preset) => preset.id === presetId)
      set((s) => {
        // Presets may have been saved or removed meanwhile, so put back only this one.
        const current = s.sparsePresetsByRepo[key]
        if (!removed || !current || current.some((preset) => preset.id === presetId)) {
          return s
        }
        return {
          sparsePresetsByRepo: {
            ...s.sparsePresetsByRepo,
            [key]: [...current, removed].sort((left, right) => left.name.localeCompare(right.name))
          }
        }
      })
      toast.error(
        translate('auto.store.slices.sparse.presets.6ed7d6010a', 'Failed to remove preset'),
        {
          description: readIpcErrorDetail(err) ?? String(err),
          duration: ERROR_TOAST_DURATION
        }
      )
      // Why: settings UI keeps confirmation/edit state until persistence succeeds.
      throw err
    }
  }
})
