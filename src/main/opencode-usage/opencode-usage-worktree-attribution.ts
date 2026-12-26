import {
  defaultUsageProjectLabel,
  normalizeComparablePath
} from '../usage/worktree-attribution/usage-path-comparison'
import type { UsageScanWorktreeRef } from '../usage/provider-lifecycle/usage-provider-contract'
import type { UsageWorktreeResolver } from '../usage/worktree-attribution/usage-worktree-resolver'
import type { OpenCodeUsageAttributedEvent, OpenCodeUsageParsedEvent } from './types'
import { localDayFromTimestamp } from '../usage/reporting/usage-local-day'

export type OpenCodeUsageWorktreeRef = UsageScanWorktreeRef

export async function attributeOpenCodeUsageEvent(
  event: OpenCodeUsageParsedEvent,
  resolveWorktree: UsageWorktreeResolver
): Promise<OpenCodeUsageAttributedEvent | null> {
  const day = localDayFromTimestamp(event.timestamp)
  if (!day) {
    return null
  }

  let repoId: string | null = null
  let worktreeId: string | null = null
  let projectKey = 'unscoped'
  let projectLabel = defaultUsageProjectLabel(event.cwd)

  if (event.cwd) {
    const worktree = resolveWorktree(event.cwd)
    if (worktree) {
      repoId = worktree.repoId
      worktreeId = worktree.worktreeId
      projectKey = `worktree:${worktree.worktreeId}`
      projectLabel = worktree.displayName
    } else {
      projectKey = `cwd:${normalizeComparablePath(event.cwd)}`
    }
  }

  return {
    ...event,
    day,
    projectKey,
    projectLabel,
    repoId,
    worktreeId
  }
}
