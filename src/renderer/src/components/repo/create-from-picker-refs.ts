import React from 'react'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  getRuntimeRepoBaseRefDefault,
  searchRuntimeRepoBaseRefs
} from '@/runtime/source-control/references/runtime-repo-client'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import {
  isWslDistroStoppedRefusal,
  wslNotRunningRefusalDistro
} from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const SEARCH_LIMIT = 30
const LAST_KNOWN_MAX_REPOS = 64

type LastKnownRefs = { defaultBaseRef: string | null; refs: string[] }

// A stopped distro refuses the picker's reads; the refs it last answered stay listed meanwhile.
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

/** `unverifiable`: WSL gave no answer, so the distro may well be running. */
type RefusedWslDistro = { distro: string; state: 'stopped' | 'unverifiable' }

function wslRefusalOf(error: unknown): RefusedWslDistro | null {
  const distro = wslNotRunningRefusalDistro(error)
  return distro
    ? { distro, state: isWslDistroStoppedRefusal(error) ? 'stopped' : 'unverifiable' }
    : null
}

/** The search refusal names the distro lower-cased; keep the spelling the default's refusal gave. */
function withKnownSpelling(
  next: RefusedWslDistro,
  current: RefusedWslDistro | null
): RefusedWslDistro {
  return current?.distro.toLowerCase() === next.distro
    ? { distro: current.distro, state: next.state }
    : next
}

type CreateFromPickerRefs = {
  defaultBaseRef: string | null
  searchResults: string[]
  isSearching: boolean
  /** The current branch search failed for a non-WSL reason. */
  searchFailed: boolean
  /** The WSL distro that refused the last read; null when the refs are current. */
  refusedWslDistro: RefusedWslDistro | null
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
  const trimmedQuery = query.trim()
  const [defaultBaseRef, setDefaultBaseRef] = React.useState<string | null>(null)
  const [searchResults, setSearchResults] = React.useState<string[]>([])
  const [isSearching, setIsSearching] = React.useState(false)
  const [failedSearchKey, setFailedSearchKey] = React.useState<string | null>(null)
  const [refusedWslDistro, setRefusedWslDistro] = React.useState<RefusedWslDistro | null>(null)
  // Retry's wake rides only the next dispatch of each read; a cancelled search drops it.
  const [wakeSeq, setWakeSeq] = React.useState(0)
  const wakeSeqRef = React.useRef(0)
  // The Retry sequence each read still owes a wake to; null once dispatched or dropped.
  const pendingWake = React.useRef<{ defaultRef: number | null; search: number | null }>({
    defaultRef: null,
    search: null
  })
  const currentSearchKey = open && repoKey ? `${repoKey}\0${trimmedQuery}\0${wakeSeq}` : null
  const searchFailed =
    !isSearching &&
    refusedWslDistro === null &&
    currentSearchKey !== null &&
    failedSearchKey === currentSearchKey

  React.useEffect(() => {
    if (!repoKey || !repoHostId) {
      return
    }
    let stale = false
    const wakeWslDistro = pendingWake.current.defaultRef !== null
    pendingWake.current.defaultRef = null
    setRefusedWslDistro(null)
    setDefaultBaseRef(lastKnownRefsByRepo.get(repoKey)?.defaultBaseRef ?? null)
    void getRuntimeRepoBaseRefDefault(repoHostId, repoId, { wakeWslDistro })
      .then((result) => {
        if (stale) {
          return
        }
        if (result.refusedWslDistro) {
          setRefusedWslDistro({
            distro: result.refusedWslDistro,
            state: result.refusedWslDistroState ?? 'stopped'
          })
          return
        }
        rememberRefs(repoKey, { defaultBaseRef: result.defaultBaseRef })
        setDefaultBaseRef(result.defaultBaseRef)
      })
      .catch((error: unknown) => {
        if (stale) {
          return
        }
        const refusal = wslRefusalOf(error)
        if (refusal) {
          setRefusedWslDistro(refusal)
        }
      })
    return () => {
      stale = true
    }
  }, [repoHostId, repoId, repoKey, wakeSeq])

  React.useEffect(() => {
    const ownsWake = (): boolean =>
      pendingWake.current.search !== null && pendingWake.current.search <= wakeSeq
    // List branches on empty queries too; minimum query length would hide nondefault branches without worktrees.
    if (
      !isRuntimeRepoRefSearchQueryWithinLimit(query) ||
      !open ||
      !repoKey ||
      !repoHostId ||
      !currentSearchKey
    ) {
      if (ownsWake()) {
        pendingWake.current.search = null
      }
      setSearchResults([])
      setFailedSearchKey(null)
      setIsSearching(false)
      return
    }
    let stale = false
    let dispatched = false
    setIsSearching(true)
    setFailedSearchKey(null)
    const timer = window.setTimeout(() => {
      dispatched = true
      const wakeWslDistro = ownsWake()
      if (wakeWslDistro) {
        pendingWake.current.search = null
      }
      void searchRuntimeRepoBaseRefs(repoHostId, repoId, trimmedQuery, SEARCH_LIMIT, {
        wakeWslDistro
      })
        .then((results) => {
          if (stale) {
            return
          }
          if (!trimmedQuery) {
            rememberRefs(repoKey, { refs: results })
          }
          setRefusedWslDistro(null)
          setFailedSearchKey(null)
          setSearchResults(results)
        })
        .catch((error: unknown) => {
          if (stale) {
            return
          }
          const refusal = wslRefusalOf(error)
          if (refusal) {
            setRefusedWslDistro((current) => withKnownSpelling(refusal, current))
            setFailedSearchKey(null)
          } else {
            console.error('[CreateFromPicker] searchBaseRefs failed', error)
            setFailedSearchKey(currentSearchKey)
          }
          setSearchResults(
            refusal && !trimmedQuery ? (lastKnownRefsByRepo.get(repoKey)?.refs ?? []) : []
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
      if (!dispatched && ownsWake()) {
        // Closed or retyped before the search ran: a later open is not that Retry.
        pendingWake.current.search = null
      }
    }
  }, [currentSearchKey, open, query, repoHostId, repoId, repoKey, trimmedQuery, wakeSeq])

  const retryStartingWslDistro = React.useCallback(() => {
    const next = wakeSeqRef.current + 1
    wakeSeqRef.current = next
    pendingWake.current = { defaultRef: next, search: next }
    setRefusedWslDistro(null)
    setFailedSearchKey(null)
    setWakeSeq(next)
  }, [])

  return {
    defaultBaseRef,
    searchResults,
    isSearching,
    searchFailed,
    refusedWslDistro,
    retryStartingWslDistro
  }
}
