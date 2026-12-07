import { disposeParkedTerminalWatchersForPtyIds } from '@/components/terminal-pane/parking/output-watchers/terminal-parked-watcher-registry'
import { toRuntimeWorktreeSelector } from '@/runtime/rpc/targets/runtime-worktree-selector'
import { isRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import type { RuntimeTerminalSummaryWithoutPreview } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '../../../../../shared/workspace-layout/terminal-tab-types'
import { worktreeIdsEqual } from '../../../../../shared/worktree/id'
import { sortedUniquePtyIds } from '../pty/terminal-pty-identities'

const ORPHAN_LISTING_LIMIT = 10_000

function hasTerminalSummaries(
  value: unknown
): value is { terminals: readonly RuntimeTerminalSummaryWithoutPreview[] } {
  return (
    value !== null &&
    typeof value === 'object' &&
    'terminals' in value &&
    Array.isArray(value.terminals)
  )
}

function collectBoundTabPtyIds(
  tabs: readonly TerminalTab[],
  terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot | undefined>> | undefined,
  attachedPtyIds: readonly string[]
): Set<string> {
  const bound = new Set(attachedPtyIds)
  for (const tab of tabs) {
    if (tab.ptyId) {
      bound.add(tab.ptyId)
    }
    for (const ptyId of Object.values(terminalLayoutsByTabId?.[tab.id]?.ptyIdsByLeafId ?? {})) {
      if (ptyId) {
        bound.add(ptyId)
      }
    }
  }
  return bound
}

export async function stopUnattachedWorktreePtys({
  attachedPtyIds,
  keepIdentifiers,
  tabs,
  terminalLayoutsByTabId,
  worktreeId
}: {
  attachedPtyIds: readonly string[]
  keepIdentifiers: boolean
  tabs: readonly TerminalTab[]
  terminalLayoutsByTabId: Readonly<Record<string, TerminalLayoutSnapshot | undefined>> | undefined
  worktreeId: string
}): Promise<{
  stoppedPtyIds: string[]
  failure?: PromiseRejectedResult
}> {
  if (typeof window === 'undefined' || typeof window.api?.runtime?.call !== 'function') {
    return { stoppedPtyIds: [] }
  }
  const response = await window.api.runtime.call({
    method: 'terminal.list',
    params: {
      worktree: toRuntimeWorktreeSelector(worktreeId),
      limit: ORPHAN_LISTING_LIMIT,
      requireFreshPtyLiveness: true,
      includeVisualLayouts: false,
      includePreview: false
    }
  })
  if (!response?.ok || !hasTerminalSummaries(response.result)) {
    return { stoppedPtyIds: [] }
  }
  const attached = new Set(attachedPtyIds)
  const boundTabPtyIds = collectBoundTabPtyIds(tabs, terminalLayoutsByTabId, attachedPtyIds)
  const unattachedPtyIds = sortedUniquePtyIds(
    response.result.terminals.flatMap((terminal) =>
      terminal.orphaned === true &&
      terminal.connected === true &&
      worktreeIdsEqual(terminal.worktreeId, worktreeId) &&
      typeof terminal.ptyId === 'string' &&
      terminal.ptyId.length > 0 &&
      !isRemoteRuntimePtyId(terminal.ptyId) &&
      !attached.has(terminal.ptyId)
        ? [terminal.ptyId]
        : []
    )
  )
  if (unattachedPtyIds.length === 0) {
    return { stoppedPtyIds: [] }
  }
  // Detached orphans have no tab that can wake them, so only saved-tab bindings retain history.
  const results = await Promise.allSettled(
    unattachedPtyIds.map((ptyId) =>
      window.api.pty.kill(ptyId, {
        keepHistory: keepIdentifiers && boundTabPtyIds.has(ptyId)
      })
    )
  )
  const stoppedPtyIds = unattachedPtyIds.filter(
    (_, index) => results[index]?.status === 'fulfilled'
  )
  disposeParkedTerminalWatchersForPtyIds(stoppedPtyIds)
  return {
    stoppedPtyIds,
    failure: results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  }
}
