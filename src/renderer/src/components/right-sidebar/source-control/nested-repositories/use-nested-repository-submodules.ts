import { useCallback, useEffect, useRef, useState } from 'react'
import { joinPath } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { NestedRepository } from './nested-repository-scan'

export type NestedSubmoduleState = {
  loading: boolean
  entries?: GitStatusEntry[]
  error?: string
}

export function nestedSubmoduleKey(repositoryPath: string, filePath: string): string {
  return `${repositoryPath}\0${filePath}`
}

/** Lazily read the inner changes of a nested repository's gitlinks. */
export function useNestedRepositorySubmodules({
  enabled,
  rootPath
}: {
  enabled: boolean
  rootPath: string
}) {
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const [states, setStates] = useState<Record<string, NestedSubmoduleState>>({})
  const statesRef = useRef(states)
  const inFlightRef = useRef(new Set<string>())
  useEffect(() => {
    statesRef.current = states
  }, [states])

  const load = useCallback(
    async (repository: NestedRepository, entry: GitStatusEntry, key: string): Promise<void> => {
      if (!enabled || inFlightRef.current.has(key)) {
        return
      }
      inFlightRef.current.add(key)
      setStates((previous) => ({ ...previous, [key]: { loading: true } }))
      try {
        const result = await window.api.git.nestedStatuses({
          rootPath,
          repositoryPaths: [joinPath(repository.path, entry.path)]
        })
        const statusEntry = result.entries[0]
        setStates((previous) => ({
          ...previous,
          [key]: statusEntry?.status
            ? { loading: false, entries: statusEntry.status.entries }
            : {
                loading: false,
                error: statusEntry?.error ?? statusEntry?.status?.readError ?? 'Unavailable'
              }
        }))
      } catch (error) {
        setStates((previous) => ({
          ...previous,
          [key]: { loading: false, error: error instanceof Error ? error.message : String(error) }
        }))
      } finally {
        inFlightRef.current.delete(key)
      }
    },
    [enabled, rootPath]
  )

  const toggle = useCallback(
    (repository: NestedRepository, entry: GitStatusEntry) => {
      const key = nestedSubmoduleKey(repository.path, entry.path)
      const willExpand = !expandedKeys.has(key)
      setExpandedKeys((previous) => {
        const next = new Set(previous)
        if (next.has(key)) {
          next.delete(key)
        } else {
          next.add(key)
        }
        return next
      })
      if (willExpand && statesRef.current[key] === undefined) {
        void load(repository, entry, key)
      }
    },
    [expandedKeys, load]
  )

  return { expandedKeys, states, toggle }
}
