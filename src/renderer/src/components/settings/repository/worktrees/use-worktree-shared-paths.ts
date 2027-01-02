import { useEffect, useMemo, useState } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import {
  getWorktreeSymlinkPathFilterState,
  type WorktreeSymlinkPathSuggestion
} from '@/lib/directory-input/directory-path-suggestion-filter'

export type UpdateRepoPaths = (repoId: string, updates: Partial<Repo>) => void | Promise<boolean>

export type WorktreeSharedPathPickerState = {
  open: boolean
  setOpen: (open: boolean) => void
  query: string
  setQuery: (query: string) => void
  queryTrimmed: string
  filtered: WorktreeSymlinkPathSuggestion[]
  showLiteralItem: boolean
  commit: (rawName: string) => void
}

type DirectorySuggestionState = {
  requestKey: string
  entries: WorktreeSymlinkPathSuggestion[]
}

const EMPTY_WORKTREE_SYMLINK_PATHS: readonly string[] = []

async function persistSharedPaths(
  updateRepo: UpdateRepoPaths,
  repoId: string,
  nextPaths: string[]
): Promise<boolean> {
  try {
    const saved = await Promise.resolve(updateRepo(repoId, { symlinkPaths: nextPaths }))
    return saved !== false
  } catch {
    return false
  }
}

/** The project's shared paths, how to add and remove one, and what the picker suggests. */
export function useWorktreeSharedPaths(
  repo: Repo,
  updateRepo: UpdateRepoPaths
): {
  paths: readonly string[]
  remove: (path: string) => void
  saving: boolean
  saveFailed: boolean
  picker: WorktreeSharedPathPickerState
} {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [saveFailed, setSaveFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  const paths = repo.symlinkPaths ?? EMPTY_WORKTREE_SYMLINK_PATHS
  // Only local selected repos may inspect this filesystem; focused host is not ownership evidence.
  const useLocalDirectorySuggestions = getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
  const directorySuggestionKey = `${repo.path}\n${repo.connectionId ?? ''}`
  const [directorySuggestions, setDirectorySuggestions] = useState<DirectorySuggestionState>(
    () => ({
      requestKey: directorySuggestionKey,
      entries: []
    })
  )

  useEffect(() => {
    if (!useLocalDirectorySuggestions) {
      return
    }
    let cancelled = false
    void window.api.fs
      .readDir({ dirPath: repo.path, connectionId: repo.connectionId ?? undefined })
      .then((list) => {
        if (cancelled) {
          return
        }
        setDirectorySuggestions({
          requestKey: directorySuggestionKey,
          entries: list.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory }))
        })
      })
      .catch(() => {
        // Suggestions are optional; free-text paths remain usable after read failure.
      })
    return () => {
      cancelled = true
    }
  }, [useLocalDirectorySuggestions, repo.path, repo.connectionId, directorySuggestionKey])

  const { queryTrimmed, filtered, showLiteralItem } = useMemo(() => {
    const suggestionEntries =
      useLocalDirectorySuggestions && directorySuggestions.requestKey === directorySuggestionKey
        ? directorySuggestions.entries
        : []
    return getWorktreeSymlinkPathFilterState({
      query,
      suggestions: suggestionEntries,
      existingPaths: paths
    })
  }, [query, paths, directorySuggestionKey, directorySuggestions, useLocalDirectorySuggestions])

  const savePaths = async (nextPaths: string[]): Promise<boolean> => {
    // Why: paths update only when the host answers, so an edit before then would build on stale paths.
    setSaving(true)
    const saved = await persistSharedPaths(updateRepo, repo.id, nextPaths)
    setSaving(false)
    setSaveFailed(!saved)
    return saved
  }
  const commit = (rawName: string): void => {
    const trimmed = rawName.trim().replace(/^\/+/, '')
    if (!trimmed || paths.includes(trimmed)) {
      setQuery('')
      return
    }
    void savePaths([...paths, trimmed]).then((saved) => {
      if (saved) {
        setQuery('')
        setOpen(false)
      }
    })
  }

  const remove = (path: string): void => {
    void savePaths(paths.filter((p) => p !== path))
  }

  return {
    paths,
    remove,
    saving,
    saveFailed,
    picker: { open, setOpen, query, setQuery, queryTrimmed, filtered, showLiteralItem, commit }
  }
}
