import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { CreateSparseCheckoutRequest, SparsePreset } from '#shared/worktree/create-types'
import {
  normalizeSparseDirectoryLines,
  sparseDirectoriesMatch
} from '#shared/worktree/creation/sparse-directory-paths'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { sparsePresetCacheKey } from '@/store/slices/worktrees/create/sparse-presets'
import { useAppStoreKey } from '@/store/use-app-store-keys'

const NO_PRESETS: SparsePreset[] = []

/** The repo's sparse checkout presets, the one picked for this worktree, and what Create sends for it. */
export function useSparseCheckout({
  initial,
  enabled,
  repoId,
  executionHostId,
  connectionId,
  isGit
}: {
  initial?: { presetId: string; directories: string }
  enabled: boolean
  repoId: string
  executionHostId: ExecutionHostId | null
  connectionId: string | null | undefined
  isGit: boolean
}) {
  const t = useTranslate()
  const presetsByRepo = useAppStoreKey('sparsePresetsByRepo')
  const [picked, setPicked] = useState<Pick<SparsePreset, 'id' | 'directories'> | null>(() =>
    initial
      ? { id: initial.presetId, directories: normalizeSparseDirectoryLines(initial.directories) }
      : null
  )

  const presets =
    (executionHostId && presetsByRepo[sparsePresetCacheKey(repoId, executionHostId)]) || NO_PRESETS

  if (
    initial &&
    picked?.id === initial.presetId &&
    executionHostId &&
    presetsByRepo[sparsePresetCacheKey(repoId, executionHostId)] &&
    !presets.some((preset) => preset.id === picked.id)
  ) {
    setPicked(null)
  }

  // Load before a pick: the list in Advanced is always visible.
  useEffect(() => {
    if (!enabled || !repoId || !isGit || connectionId || !executionHostId) {
      return
    }
    if (presetsByRepo[sparsePresetCacheKey(repoId, executionHostId)] === undefined) {
      void appStoreActions.fetchSparsePresets(repoId, executionHostId)
    }
  }, [
    enabled,
    repoId,
    isGit,
    connectionId,
    executionHostId,
    presetsByRepo // also retries a failed load when another repo's presets change
  ])

  const request = useMemo((): CreateSparseCheckoutRequest | undefined => {
    if (!picked || !isGit) {
      return undefined
    }
    const directories = normalizeSparseDirectoryLines(picked.directories.join('\n'))
    // A preset edited or removed since the pick no longer describes these directories.
    const saved = presets.find((preset) => preset.id === picked.id)
    return saved && sparseDirectoriesMatch(saved.directories, directories)
      ? { directories, presetId: saved.id }
      : { directories }
  }, [isGit, picked, presets])

  // A preset still saving when the project changed belongs to the earlier one.
  const select = useLatestHandler((preset: SparsePreset | null): void => {
    if (!preset || preset.repoId === repoId) {
      setPicked(preset)
    }
  })
  const reset = useCallback((): void => setPicked(null), [])

  return {
    presets,
    selectedPresetId: picked?.id ?? null,
    request,
    error: request ? getSparseCheckoutError(request.directories, Boolean(connectionId), t) : null,
    select,
    reset
  }
}

function getSparseCheckoutError(
  directories: string[],
  isSshRepo: boolean,
  t: Translate
): string | null {
  if (isSshRepo) {
    return t(
      'auto.hooks.useComposerState.sparseError.localReposOnly',
      'Sparse checkout is only supported for local repos right now.'
    )
  }
  if (directories.length === 0) {
    return t(
      'auto.hooks.useComposerState.sparseError.emptyDirectories',
      'Enter at least one repo-relative directory.'
    )
  }
  if (directories.some((entry) => entry === '.' || entry.split('/').includes('..'))) {
    return t(
      'auto.hooks.useComposerState.sparseError.invalidDirectories',
      'Use repo-relative directories, not root or parent paths.'
    )
  }
  return null
}
