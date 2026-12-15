import { lstat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { uncRouteKey } from '../../shared/file-access/wsl-paths'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import { createUsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import { isMissingTranscriptPathError } from '../ai-vault/discovery/session-path-absence'
import {
  fingerprint,
  listDirectory,
  validSnapshot,
  type CachedConversation
} from './conversation-sources'
import { conversationCwd, conversationWorkspaces } from './conversation-workspaces'
import { readConversationDatabase } from './conversation-database'
import { aggregateUsage } from './aggregation'

export async function scanAntigravityUsage(
  { roots, unavailableParents = new Set() }: { roots: string[]; unavailableParents?: Set<string> },
  worktrees: UsageScanWorktreeRef[],
  previous: CachedConversation[],
  progress: (count: number) => void = () => {}
) {
  const cached = new Map(previous.filter(validSnapshot).map((entry) => [entry.path, entry]))
  const byRoot = Map.groupBy(cached.values(), (entry) => dirname(dirname(entry.path)))
  const retained = new Set(
    [...byRoot.keys()].filter(
      (root) => unavailableParents.has(dirname(root)) && !roots.includes(root)
    )
  )
  let unavailable = unavailableParents.size
  const sources: CachedConversation[] = []
  function reuseRoot(root: string) {
    for (const entry of byRoot.get(root) ?? []) {
      sources.push(entry)
    }
  }
  const scanRoots = retained.size ? [...roots, ...retained].sort() : roots
  for (const root of scanRoots) {
    progress(0)
    if (retained.has(root)) {
      reuseRoot(root)
      continue
    }
    const directory = join(root, 'conversations')
    let ids: string[]
    try {
      if (!(await lstat(root)).isDirectory()) {
        continue
      }
      const entries = await listDirectory(directory)
      ids = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith('.db'))
        .map((entry) => entry.name.slice(0, -3))
        .sort()
    } catch (error) {
      if (!isMissingTranscriptPathError(error)) {
        unavailable++
        reuseRoot(root)
      }
      continue
    }
    if (!ids.length) {
      continue
    }
    const projects = await conversationWorkspaces(root, ids)
    if (projects === null) {
      unavailable++
    }
    for (const id of ids) {
      const path = join(directory, `${id}.db`)
      const prior = cached.get(path)
      try {
        const stamp = await fingerprint(path)
        const data = prior?.stamp === stamp ? prior : readConversationDatabase(path)
        const workspace = await conversationCwd(root, id, projects, prior?.cwd)
        if (workspace.unavailable) {
          unavailable++
        }
        sources.push({ ...data, id, path, stamp, cwd: workspace.cwd })
      } catch {
        unavailable++
        if (prior) {
          sources.push(prior)
        }
      }
      progress(1)
    }
  }

  const resolver = await createUsageWorktreeResolver(
    worktrees.filter((tree) => !uncRouteKey(tree.path))
  )
  const { undated, ...report } = aggregateUsage(sources, resolver)
  return { ...report, sources, coverage: { unavailable, undated } }
}
