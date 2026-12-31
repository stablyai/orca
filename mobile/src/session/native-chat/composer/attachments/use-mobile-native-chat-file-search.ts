import { useCallback, useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../../../transport/rpc/rpc-client-contract'
import { nativeChatFileSearchRead } from '../../../../files/explorer/native-chat-file-search-operations'
import {
  getPreparedQuickOpenFiles,
  QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS,
  rankQuickOpenFiles
} from '../../../../../../src/shared/quick-open/quick-open-path-search'
import { withFolderPaths } from '../../../../../../src/shared/quick-open/quick-open-folder-paths'

const FILE_SEARCH_DEBOUNCE_MS = 120
const FILE_SEARCH_RESULT_LIMIT = 16
const FILE_SEARCH_QUERY_CACHE_LIMIT = 20
// As long as the host keeps its own file list, so files an agent just made turn up.
const FILE_SEARCH_MAX_AGE_MS = 30_000

/** Ranks the paths with the folders holding them, as desktop's `@` does. */
function rankWithFolders(paths: readonly string[], query: string, limit: number): string[] {
  return rankQuickOpenFiles(query, getPreparedQuickOpenFiles(withFolderPaths(paths)), limit).map(
    (result) => result.path
  )
}

type SearchAnswer = {
  query: string | null
  paths: string[]
  client: RpcClient | null
  worktreeId: string | null
}
/** Keep the typed spelling so the host can rank an exact path before applying the limit. */
export function normalizeFileSearchQuery(query: string): string {
  return query.trim().slice(0, QUICK_OPEN_REMOTE_QUERY_MAX_CODE_UNITS)
}

const NO_ANSWER: SearchAnswer = { query: null, paths: [], client: null, worktreeId: null }

export function useMobileNativeChatFileSearch(args: {
  client: RpcClient | null
  worktreeId: string
  /** How many paths to rank (the host takes at most 32); the `@` menu shows a few, Files more. */
  limit?: number
}): {
  nativeChatFilePaths: string[]
  /** The normalized query the paths answer; null while a newer one is pending. */
  nativeChatFilesQuery: string | null
  loadNativeChatFiles: (query: string) => void
} {
  const { client, worktreeId, limit = FILE_SEARCH_RESULT_LIMIT } = args
  // The answer names the workspace it is for: until the reset below runs, it can still be another's.
  const [answer, setAnswer] = useState<SearchAnswer>(NO_ANSWER)
  const setNativeChatFilePaths = useCallback(
    (paths: string[], query: string | null = null) =>
      setAnswer({ query, paths, client, worktreeId }),
    [client, worktreeId]
  )
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const sequenceRef = useRef(0)
  // The query on its way: asked again meanwhile, it is the same question.
  const waitingRef = useRef<{ query: string; sequence: number; generation: number } | null>(null)
  const queryCacheRef = useRef(new Map<string, { paths: string[]; at: number }>())
  const queryCacheGenerationRef = useRef<number | null>(null)

  const loadRef = useRef<(query: string) => void>(() => {})
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    sequenceRef.current++
    queryCacheRef.current.clear()
    queryCacheGenerationRef.current = null
    setNativeChatFilePaths([])
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [client, worktreeId])

  const loadNativeChatFiles = useCallback(
    (query: string) => {
      if (!client) {
        // Nothing to ask, so the query is answered with nothing rather than left waiting.
        setNativeChatFilePaths([], normalizeFileSearchQuery(query))
        return
      }
      const generation = client.getGeneration?.() ?? 0
      if (queryCacheGenerationRef.current !== generation) {
        queryCacheGenerationRef.current = generation
        queryCacheRef.current.clear()
      }
      const normalizedQuery = normalizeFileSearchQuery(query)
      const cacheKey = /[\\/]/.test(normalizedQuery)
        ? normalizedQuery
        : normalizedQuery.toLowerCase()
      const cachedEntry = queryCacheRef.current.get(cacheKey)
      const cached =
        cachedEntry && Date.now() - cachedEntry.at < FILE_SEARCH_MAX_AGE_MS
          ? cachedEntry.paths
          : undefined
      if (cached) {
        // Cancel and stale pending debounce work before cached results display so late queries cannot overwrite them.
        if (timerRef.current) {
          clearTimeout(timerRef.current)
          timerRef.current = null
        }
        sequenceRef.current++
        setNativeChatFilePaths(cached, normalizedQuery)
        return
      }
      const waiting = waitingRef.current
      if (
        waiting?.query === normalizedQuery &&
        waiting.sequence === sequenceRef.current &&
        waiting.generation === generation
      ) {
        return
      }
      if (timerRef.current) {
        clearTimeout(timerRef.current)
      }
      const sequence = ++sequenceRef.current
      waitingRef.current = { query: normalizedQuery, sequence, generation }
      const lastPaths = cachedEntry?.paths ?? []
      setNativeChatFilePaths(lastPaths)
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        const isCurrentRequest = (): boolean =>
          mountedRef.current &&
          sequenceRef.current === sequence &&
          (client.getGeneration?.() ?? 0) === generation
        const applyPaths = (paths: string[]): void => {
          if (!isCurrentRequest()) {
            return
          }
          queryCacheRef.current.delete(cacheKey)
          queryCacheRef.current.set(cacheKey, { paths, at: Date.now() })
          while (queryCacheRef.current.size > FILE_SEARCH_QUERY_CACHE_LIMIT) {
            const oldest = queryCacheRef.current.keys().next().value
            if (oldest === undefined) {
              break
            }
            queryCacheRef.current.delete(oldest)
          }
          setNativeChatFilePaths(paths, normalizedQuery)
        }
        // A failed read answers the query with its last paths, uncached, so a caller waiting on it stops waiting.
        const answerLastPaths = (): void => {
          if (isCurrentRequest()) {
            setNativeChatFilePaths(lastPaths, normalizedQuery)
          }
        }
        void (async () => {
          if (!isCurrentRequest()) {
            return
          }
          const response = await nativeChatFileSearchRead.request(client, {
            worktree: `id:${worktreeId}`,
            query: normalizedQuery,
            limit
          })
          const accepted = nativeChatFileSearchRead.interpret(response)
          if (!isCurrentRequest()) {
            return
          }
          if (accepted.accepted) {
            applyPaths(rankWithFolders(accepted.value, normalizedQuery, limit))
            return
          }
          answerLastPaths()
        })()
          .catch(answerLastPaths)
          .finally(() => {
            if (waitingRef.current?.sequence === sequence) {
              waitingRef.current = null
            }
            // A connection cutover retired this read; the query still on screen asks again.
            if (
              mountedRef.current &&
              sequenceRef.current === sequence &&
              (client.getGeneration?.() ?? 0) !== generation
            ) {
              loadRef.current(query)
            }
          })
      }, FILE_SEARCH_DEBOUNCE_MS)
    },
    [client, limit, setNativeChatFilePaths, worktreeId]
  )
  useEffect(() => {
    loadRef.current = loadNativeChatFiles
  }, [loadNativeChatFiles])

  return {
    nativeChatFilePaths: answer.paths,
    nativeChatFilesQuery:
      answer.client === client && answer.worktreeId === worktreeId ? answer.query : null,
    loadNativeChatFiles
  }
}
