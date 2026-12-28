import type { Translate } from '@/i18n/use-translate'
import { readTabMapChanges } from '@/store/record-transitions/keyed-record-change-reads'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import type { BuildActivityEventsArgs } from './activity-event-builder'
import type { ActivityEventOwner } from './activity-event-builder-context'
import type { ActivityTabHostIndex } from '@/lib/workspace/activity/activity-tab-hosts'
import { standaloneActivityWorktreeScope } from './activity-standalone-worktree'

export type ActivityOwnerCache = {
  generation: number
  worktreeMap: BuildActivityEventsArgs['worktreeMap']
  repos: BuildActivityEventsArgs['repos']
  repoMap: BuildActivityEventsArgs['repoMap']
  /** Latest tab map whose workspace key presence matched `entries` (used for `knownWorktree`). */
  tabPresenceSource: BuildActivityEventsArgs['tabsByWorktree']
  hosts: ActivityTabHostIndex
  hostsVersion: number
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

/** True when `next` kept the exact same set of present worktree buckets (so `knownWorktree` is unchanged). */
function sameTabWorkspacePresence(
  next: Record<string, TerminalTab[]>,
  previous: Record<string, TerminalTab[]>
): boolean {
  if (next === previous) {
    return true
  }
  const changes = readTabMapChanges(next, previous)
  if (!changes || changes.kind !== 'addressed' || changes.workspaceSetChanged) {
    return false
  }
  for (const worktreeId of changes.workspaceIds) {
    if (Boolean(next[worktreeId]) !== Boolean(previous[worktreeId])) {
      return false
    }
  }
  return true
}

/** Persistent workspace/host owner memo; clears and bumps generation whenever any owner input changes. */
export function resolveActivityOwnerCache(
  args: BuildActivityEventsArgs,
  tabHosts: { hosts: ActivityTabHostIndex; hostsVersion: number },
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
    previous.hosts === tabHosts.hosts &&
    previous.hostsVersion === tabHosts.hostsVersion &&
    previous.resolveWorktree === args.resolveWorktree &&
    sameResolverInputs &&
    previous.t === t &&
    previous.scope === scope &&
    sameTabWorkspacePresence(args.tabsByWorktree, previous.tabPresenceSource)
  ) {
    // Advance tabPresenceSource so addressed checks stay single-hop.
    previous.tabPresenceSource = args.tabsByWorktree
    return previous
  }
  const generation = cache.ownerGeneration + 1
  cache.ownerGeneration = generation
  const next: ActivityOwnerCache = {
    generation,
    worktreeMap: args.worktreeMap,
    repos: args.repos,
    repoMap: args.repoMap,
    tabPresenceSource: args.tabsByWorktree,
    hosts: tabHosts.hosts,
    hostsVersion: tabHosts.hostsVersion,
    resolveWorktree: args.resolveWorktree,
    resolveWorktreeInputs: args.resolveWorktreeInputs ? [...args.resolveWorktreeInputs] : undefined,
    t,
    scope,
    entries: new Map()
  }
  cache.owners = next
  return next
}
