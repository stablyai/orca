import { useEffect, useMemo, useState } from 'react'
import type { GitHubCloneableRepository } from '../../../../../../shared/github/repositories/github-cloneable-repository'

const SEARCH_MIN_LENGTH = 3
const SEARCH_DEBOUNCE_MS = 400

export type GitHubCloneableRepositoriesState = {
  status: 'loading' | 'ready' | 'unavailable' | 'unsupported'
  repositories: GitHubCloneableRepository[]
  isSearching: boolean
}

export function filterRepositoriesByName(
  repositories: readonly GitHubCloneableRepository[],
  filter: string
): GitHubCloneableRepository[] {
  const needle = filter.trim().toLowerCase()
  if (!needle) {
    return [...repositories]
  }
  return repositories.filter((repo) => repo.fullName.toLowerCase().includes(needle))
}

/** The viewer's own repos first, then GitHub search hits they don't already have. */
export function mergeRepositoryResults(
  own: readonly GitHubCloneableRepository[],
  searched: readonly GitHubCloneableRepository[]
): GitHubCloneableRepository[] {
  const seen = new Set(own.map((repo) => repo.fullName.toLowerCase()))
  return [...own, ...searched.filter((repo) => !seen.has(repo.fullName.toLowerCase()))]
}

export function useGitHubCloneableRepositories(filter: string): GitHubCloneableRepositoriesState {
  const [status, setStatus] = useState<GitHubCloneableRepositoriesState['status']>('loading')
  const [own, setOwn] = useState<GitHubCloneableRepository[]>([])
  const [searched, setSearched] = useState<{
    query: string
    repositories: GitHubCloneableRepository[]
  } | null>(null)
  const query = filter.trim()
  const shouldSearch = query.length >= SEARCH_MIN_LENGTH

  useEffect(() => {
    let cancelled = false
    void window.api.gh
      .listCloneableRepos()
      .then((listing) => {
        if (cancelled) {
          return
        }
        if (listing.ok) {
          setOwn(listing.repositories)
          setStatus('ready')
        } else {
          setStatus(listing.reason)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setStatus('unavailable')
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!shouldSearch || status !== 'ready') {
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      void window.api.gh
        .listCloneableRepos({ query })
        .then((listing) => {
          if (!cancelled) {
            setSearched({ query, repositories: listing.ok ? listing.repositories : [] })
          }
        })
        .catch(() => {
          if (!cancelled) {
            setSearched({ query, repositories: [] })
          }
        })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query, shouldSearch, status])

  const repositories = useMemo(() => {
    const ownMatches = filterRepositoriesByName(own, query)
    if (!shouldSearch || searched?.query !== query) {
      return ownMatches
    }
    return mergeRepositoryResults(ownMatches, searched.repositories)
  }, [own, query, searched, shouldSearch])

  return {
    status,
    repositories,
    isSearching: shouldSearch && status === 'ready' && searched?.query !== query
  }
}
