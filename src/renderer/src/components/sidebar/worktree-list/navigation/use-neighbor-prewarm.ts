import { useEffect } from 'react'
import { setTerminalPrewarmWorktrees } from '@/components/terminal/worktree-prewarm/terminal-worktree-prewarm'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import type { PinnedWorktreeDisplayPolicy } from '../../../../../../shared/sidebar-list/row-types'
import { findNeighborWorkspaceRows } from './neighbor-workspace-rows'

// Settle first so prewarm never competes with the switch that just happened or a key-repeat scan.
const NEIGHBOR_PREWARM_DELAY_MS = 500

/** Keep the workspaces one keyboard step away warm, so stepping lands on a live surface. */
export function useWorkspaceNeighborPrewarm(args: {
  rows: HostSectionRow[]
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: ExecutionHostId | null
}): void {
  const { rows, pinnedDisplayPolicy, activeWorktreeId, activeWorkspaceExecutionHostId } = args
  useEffect(() => {
    if (activeWorktreeId === null) {
      setTerminalPrewarmWorktrees('neighbor', [])
      return
    }
    const timer = window.setTimeout(() => {
      const neighborIds = new Set<string>()
      for (const { worktree, hostId } of findNeighborWorkspaceRows({
        rows,
        pinnedDisplayPolicy,
        activeWorktreeId,
        activeWorkspaceExecutionHostId
      })) {
        // Remote remounts replay snapshots over the network; a speculative neighbor stays local-only.
        if (worktree.id !== activeWorktreeId && parseExecutionHostId(hostId)?.kind === 'local') {
          neighborIds.add(worktree.id)
        }
      }
      setTerminalPrewarmWorktrees('neighbor', [...neighborIds])
    }, NEIGHBOR_PREWARM_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [rows, pinnedDisplayPolicy, activeWorktreeId, activeWorkspaceExecutionHostId])
  useEffect(() => () => setTerminalPrewarmWorktrees('neighbor', []), [])
}
