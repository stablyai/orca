import type { Translate } from '@/i18n/use-translate'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import type { ActivityEventOwner } from './activity-event-builder-context'
import { standaloneActivityWorktreeScope } from './activity-standalone-worktree'

export type ActivityOwnerCache = {
  generation: number
  worktreeMap: BuildActivityEventsArgs['worktreeMap']
  repos: BuildActivityEventsArgs['repos']
  repoMap: BuildActivityEventsArgs['repoMap']
  resolveWorktree: BuildActivityEventsArgs['resolveWorktree']
  resolveWorktreeInputs: readonly unknown[] | undefined
  t: Translate | undefined
  scope: string
  entries: Map<string, ActivityEventOwner>
}

export type ActivityOwnerCacheHost = {
  owners?: ActivityOwnerCache
  ownerGeneration: number
}

function sameItems(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

/** Persistent workspace/host owner memo; clears and bumps generation whenever any owner input changes. */
export function resolveActivityOwnerCache(
  args: BuildActivityEventsArgs,
  cache: ActivityOwnerCacheHost | undefined,
  t: Translate | undefined
): { generation: number; entries: Map<string, ActivityEventOwner> } {
  if (!cache) {
    return { generation: 0, entries: new Map() }
  }
  const scope = standaloneActivityWorktreeScope()
  const previous = cache.owners
  const sameResolverInputs =
    !args.resolveWorktree && !args.confirmsWorktreeAbsence
      ? true
      : args.resolveWorktreeInputs !== undefined &&
        previous?.resolveWorktreeInputs !== undefined &&
        sameItems(previous.resolveWorktreeInputs, args.resolveWorktreeInputs)
  if (
    previous &&
    previous.worktreeMap === args.worktreeMap &&
    previous.repos === args.repos &&
    previous.repoMap === args.repoMap &&
    previous.resolveWorktree === args.resolveWorktree &&
    sameResolverInputs &&
    previous.t === t &&
    previous.scope === scope
  ) {
    return previous
  }
  const generation = cache.ownerGeneration + 1
  cache.ownerGeneration = generation
  const next: ActivityOwnerCache = {
    generation,
    worktreeMap: args.worktreeMap,
    repos: args.repos,
    repoMap: args.repoMap,
    resolveWorktree: args.resolveWorktree,
    resolveWorktreeInputs: args.resolveWorktreeInputs ? [...args.resolveWorktreeInputs] : undefined,
    t,
    scope,
    entries: new Map()
  }
  cache.owners = next
  return next
}
