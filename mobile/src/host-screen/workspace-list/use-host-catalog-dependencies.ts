import { useState } from 'react'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'
import type { HostWorktreeDisplay } from '../catalog/host-worktree-display'
import { hostCatalogDependencies } from './host-catalog-dependencies'

export function useHostCatalogDependencies(
  hostId: string | undefined,
  authority: string | undefined,
  display: HostWorktreeDisplay,
  answeredRepos: readonly SectionRepo[] | undefined
) {
  const { listing, source } = display
  const [held, setHeld] = useState<{
    hostId: string | undefined
    authority: string | undefined
    listing: HostWorktreeDisplay['listing']
    source: HostWorktreeDisplay['source']
    answeredRepos: typeof answeredRepos
    dependencies: ReturnType<typeof hostCatalogDependencies>
  }>()
  const previous = held?.hostId === hostId && held?.authority === authority ? held : undefined
  if (
    previous &&
    previous.listing === listing &&
    previous.source === source &&
    previous.answeredRepos === answeredRepos
  ) {
    return previous.dependencies
  }
  const dependencies = hostCatalogDependencies(
    display,
    answeredRepos,
    previous?.dependencies.contradictions
  )
  setHeld({ hostId, authority, listing, source, answeredRepos, dependencies })
  return dependencies
}
