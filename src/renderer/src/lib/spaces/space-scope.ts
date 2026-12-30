import { useMemo } from 'react'
import type { Repo } from '#shared/repository/repo-types'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import { hasSpaces, spaceIdOfProject } from './space-layout'
import { readSpaces, useSpaces, type Spaces } from './space-storage'

/** Spaces are the main window's; a project window lists only its own project. */
export const isScoped = ({ layout }: Spaces): boolean => hasSpaces(layout) && isMainWindow()

const isInActiveSpace = ({ layout, active }: Spaces, repo: Pick<Repo, 'id'>): boolean =>
  spaceIdOfProject(layout, repo.id) === active.id

const cache = new WeakMap<readonly Repo[], { spaces: Spaces; scoped: Repo[] }>()

/** Another Space's projects read as hidden, for building lists only: never write these back. */
function hideOutsideSpace<T extends readonly Repo[]>(repos: T, spaces: Spaces): T | Repo[] {
  if (!isScoped(spaces)) {
    return repos
  }
  const hit = cache.get(repos)
  if (hit?.spaces === spaces) {
    return hit.scoped
  }
  const scoped = repos.map((repo) =>
    isInActiveSpace(spaces, repo) ? repo : { ...repo, hiddenAt: repo.hiddenAt ?? 0 }
  )
  cache.set(repos, { spaces, scoped })
  return scoped
}

export const useReposHiddenOutsideSpace = <T extends readonly Repo[]>(repos: T): T | Repo[] =>
  hideOutsideSpace(repos, useSpaces())

export function withReposHiddenOutsideSpace(state: AppState): AppState {
  const repos = hideOutsideSpace(state.repos, readSpaces())
  return repos === state.repos ? state : { ...state, repos }
}

export function useReposInSpace(repos: readonly Repo[]): readonly Repo[] {
  const spaces = useSpaces()
  return useMemo(
    () => (isScoped(spaces) ? repos.filter((repo) => isInActiveSpace(spaces, repo)) : repos),
    [repos, spaces]
  )
}

type ThreadProject = { repo: Pick<Repo, 'id'> | null }

/** Threads without a project belong to no Space, so every Space lists them. */
export function isListedInSpace(spaces = readSpaces()): (thread: ThreadProject) => boolean {
  const scoped = isScoped(spaces)
  return ({ repo }) => !scoped || !repo || isInActiveSpace(spaces, repo)
}

export function useIsListedInSpace(): (thread: ThreadProject) => boolean {
  const spaces = useSpaces()
  return useMemo(() => isListedInSpace(spaces), [spaces])
}

/** Keeps the list it was given when it drops nothing. */
export function useThreadsInSpace<T extends ThreadProject>(threads: T[]): T[] {
  const isListed = useIsListedInSpace()
  return useMemo(
    () => (threads.every(isListed) ? threads : threads.filter(isListed)),
    [threads, isListed]
  )
}
