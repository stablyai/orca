import React from 'react'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getRuntimeRepoBaseRefDefault,
  searchRuntimeRepoBaseRefs
} from '@/runtime/source-control/references/runtime-repo-client'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import { wslNotRunningRefusalDistro } from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const SEARCH_LIMIT = 30
const LAST_KNOWN_MAX_REPOS = 64

type LastKnownRefs = { defaultBaseRef: string | null; refs: string[] }

// A stopped distro refuses the picker's reads (E9); the refs it last answered stay listed meanwhile.
const lastKnownRefsByRepo = new Map<string, LastKnownRefs>()

function rememberRefs(key: string, patch: Partial<LastKnownRefs>): void {
  const current = lastKnownRefsByRepo.get(key) ?? { defaultBaseRef: null, refs: [] }
  lastKnownRefsByRepo.delete(key)
  lastKnownRefsByRepo.set(key, { ...current, ...patch })
  if (lastKnownRefsByRepo.size > LAST_KNOWN_MAX_REPOS) {
    const oldest = lastKnownRefsByRepo.keys().next().value
    if (oldest !== undefined) {
      lastKnownRefsByRepo.delete(oldest)
    }
  }
}

export type CreateFromPickerRefs = {
  defaultBaseRef: string | null
  searchResults: string[]
  isSearching: boolean
  /** The stopped WSL distro that refused the last read; null when the refs are current. */
  refusedWslDistro: string | null
  /** The user's Retry: reads again as a user act, which may start the distro. */
  retryStartingWslDistro: () => void
}

/** The default and branch refs a Create From picker lists; opening it never starts a stopped distro. */
export function useCreateFromPickerRefs(args: {
  repoHostId: ExecutionHostId | undefined
  repoId: string
  open: boolean
  query: string
}): CreateFromPickerRefs {
  const { repoHostId, repoId, open, query } = args
  const repoKey = repoHostId && repoId ? `${repoHostId}\0${repoId}` : null
  const [defaultBaseRef, setDefaultBaseRef] = React.useState<string | null>(null)
  const [searchResults, setSearchResults] = React.useState<string[]>([])
  const [isSearching, setIsSearching] = React.useState(false)
  const [refusedWslDistro, setRefusedWslDistro] = React.useState<string | null>(null)
  // Bumped by Retry; each read carries the wake until one with it settles.
  const [wakeSeq, setWakeSeq] = React.useState(0)
  const settledWakeSeq = React.useRef({ defaultRef: 0, search: 0 })

  React.useEffect(() => {
    if (!repoKey || !repoHostId) {
      return
    }
    let stale = false
    const wakeWslDistro = wakeSeq > settledWakeSeq.current.defaultRef
    setRefusedWslDistro(null)
    setDefaultBaseRef(lastKnownRefsByRepo.get(repoKey)?.defaultBaseRef ?? null)
    void getRuntimeRepoBaseRefDefault(repoHostId, repoId, { wakeWslDistro })
      .then((result) => {
        if (stale) {
          return
        }
        settledWakeSeq.current.defaultRef = wakeSeq
        if (result.refusedWslDistro) {
          setRefusedWslDistro(result.refusedWslDistro)
          return
        }
        rememberRefs(repoKey, { defaultBaseRef: result.defaultBaseRef })
        setDefaultBaseRef(result.defaultBaseRef)
      })
      .catch((error: unknown) => {
        if (stale) {
          return
        }
        settledWakeSeq.current.defaultRef = wakeSeq
        const distro = wslNotRunningRefusalDistro(error)
        if (distro) {
          setRefusedWslDistro(distro)
        }
      })
    return () => {
      stale = true
    }
  }, [repoHostId, repoId, repoKey, wakeSeq])

  React.useEffect(() => {
    const trimmedQuery = query.trim()
    // List branches on empty queries too; minimum query length would hide nondefault branches without worktrees.
    if (!isRuntimeRepoRefSearchQueryWithinLimit(query) || !open || !repoKey || !repoHostId) {
      setSearchResults([])
      setIsSearching(false)
      return
    }
    let stale = false
    const wakeWslDistro = wakeSeq > settledWakeSeq.current.search
    setIsSearching(true)
    const timer = window.setTimeout(() => {
      void searchRuntimeRepoBaseRefs(repoHostId, repoId, trimmedQuery, SEARCH_LIMIT, {
        wakeWslDistro
      })
        .then((results) => {
          if (stale) {
            return
          }
          settledWakeSeq.current.search = wakeSeq
          if (!trimmedQuery) {
            rememberRefs(repoKey, { refs: results })
          }
          setRefusedWslDistro(null)
          setSearchResults(results)
        })
        .catch((error: unknown) => {
          if (stale) {
            return
          }
          settledWakeSeq.current.search = wakeSeq
          const distro = wslNotRunningRefusalDistro(error)
          if (distro) {
            setRefusedWslDistro((current) => current ?? distro)
          }
          setSearchResults(
            distro && !trimmedQuery ? (lastKnownRefsByRepo.get(repoKey)?.refs ?? []) : []
          )
        })
        .finally(() => {
          if (!stale) {
            setIsSearching(false)
          }
        })
    }, 200)
    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [repoHostId, open, query, repoId, repoKey, wakeSeq])

  const retryStartingWslDistro = React.useCallback(() => {
    setRefusedWslDistro(null)
    setWakeSeq((current) => current + 1)
  }, [])

  return { defaultBaseRef, searchResults, isSearching, refusedWslDistro, retryStartingWslDistro }
}
