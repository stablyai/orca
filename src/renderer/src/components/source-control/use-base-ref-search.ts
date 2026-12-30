import { useEffect, useState } from 'react'
import { useAppStateViewActive } from '@/store/retained-views/app-state-view'
import { searchRuntimeRepoBaseRefs } from '@/runtime/source-control/references/runtime-repo-client'
import { isRuntimeRepoRefSearchQueryWithinLimit } from '@/runtime/source-control/references/runtime-repo-search-bounds'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

const MIN_QUERY_LENGTH = 2

type BaseRefSearch = {
  query: string
  setQuery: (query: string) => void
  /** The query is long enough to have an answer. */
  asked: boolean
  results: string[]
  searching: boolean
  failed: boolean
  clear: () => void
}

/** The branch search of one repo; another repo or host starts it empty. */
export function useBaseRefSearch(hostId: ExecutionHostId | null, repoId: string): BaseRefSearch {
  const viewActive = useAppStateViewActive()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<string[]>([])
  const [searching, setSearching] = useState(false)
  const [failedKey, setFailedKey] = useState<string | null>(null)
  const trimmedQuery = query.trim()
  const searchKey = hostId ? `${hostId}\0${repoId}\0${trimmedQuery}` : null

  useEffect(() => {
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change -- clears in the same commit as useWatchedBaseRefDefault
    setQuery('')
    // oxlint-disable-next-line react-doctor/no-adjust-state-on-prop-change
    setResults([])
  }, [hostId, repoId])

  useEffect(() => {
    if (!viewActive) {
      return
    }
    if (
      !isRuntimeRepoRefSearchQueryWithinLimit(query) ||
      trimmedQuery.length < MIN_QUERY_LENGTH ||
      !hostId ||
      !searchKey
    ) {
      setResults([])
      setFailedKey(null)
      setSearching(false)
      return
    }

    let stale = false
    setSearching(true)
    setFailedKey(null)

    const timer = window.setTimeout(() => {
      void searchRuntimeRepoBaseRefs(hostId, repoId, trimmedQuery, 20)
        .then((found) => {
          if (!stale) {
            setResults(found)
            setFailedKey(null)
          }
        })
        .catch((err) => {
          if (!stale) {
            console.error('[BaseRefPicker] searchBaseRefs failed', err)
            setResults([])
            setFailedKey(searchKey)
          }
        })
        .finally(() => {
          if (!stale) {
            setSearching(false)
          }
        })
    }, 200)

    return () => {
      stale = true
      window.clearTimeout(timer)
    }
  }, [hostId, query, repoId, searchKey, trimmedQuery, viewActive])

  return {
    query,
    setQuery,
    asked: trimmedQuery.length >= MIN_QUERY_LENGTH,
    results,
    searching,
    failed: searchKey !== null && failedKey === searchKey,
    clear: () => {
      setQuery('')
      setResults([])
      setFailedKey(null)
    }
  }
}
