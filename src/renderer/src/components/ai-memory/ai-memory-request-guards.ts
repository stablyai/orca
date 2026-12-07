import { useCallback, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AiMemoryBootstrapSnapshot,
  AiMemorySearchResult
} from '../../../../shared/ai-memory/ai-memory-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { searchAiMemory } from '@/runtime/ai-memory/ai-memory-client'

export type SelectedMemoryScope = {
  workspace: string
  project: string
  repoId?: string
  label: string
}

export function scopeKeyOf(scope: SelectedMemoryScope | null): string {
  return scope ? `${scope.workspace}::${scope.project}` : ''
}

export function pickDefaultMemoryScope(
  snapshot: AiMemoryBootstrapSnapshot
): SelectedMemoryScope | null {
  const firstLinked = snapshot.linkedRepos.find((r) => r.link)
  if (firstLinked?.link) {
    return {
      workspace: firstLinked.link.workspace,
      project: firstLinked.link.project,
      repoId: firstLinked.repoId,
      label: firstLinked.repoName
    }
  }
  const firstProject = snapshot.projects[0]
  if (firstProject) {
    return {
      workspace: firstProject.workspace,
      project: firstProject.project,
      label: firstProject.project
    }
  }
  return null
}

export function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function useAiMemorySearch(
  target: RuntimeClientTarget | null,
  scope: { workspace: string; project: string } | null,
  limit?: number
) {
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<AiMemorySearchResult[] | null>(null)
  const [searching, setSearching] = useState(false)
  const searchReqRef = useRef(0)

  const clearSearch = useCallback(() => {
    searchReqRef.current += 1
    setSearching(false)
    setSearchQuery('')
    setSearchResults(null)
  }, [])

  const invalidateSearch = useCallback(() => {
    searchReqRef.current += 1
    setSearching(false)
    setSearchResults(null)
  }, [])

  const runSearch = useCallback(
    async (query: string) => {
      const id = ++searchReqRef.current
      setSearchQuery(query)
      const trimmed = query.trim()
      if (!trimmed || !target || !scope) {
        setSearchResults(null)
        setSearching(false)
        return
      }
      setSearchResults(null)
      setSearching(true)
      try {
        const results = await searchAiMemory(target, {
          workspace: scope.workspace,
          project: scope.project,
          query: trimmed,
          limit
        })
        if (searchReqRef.current !== id) {
          return
        }
        setSearchResults(results)
      } catch (error) {
        if (searchReqRef.current === id) {
          setSearchResults(null)
          toast.error(formatErrorMessage(error))
        }
      }
      if (searchReqRef.current === id) {
        setSearching(false)
      }
    },
    [limit, scope, target]
  )

  return {
    searchQuery,
    setSearchQuery,
    searchResults,
    searching,
    clearSearch,
    invalidateSearch,
    runSearch
  }
}
