import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  CommandOf,
  LayoutApplyReply
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { LayoutCommandRunOptions, WindowLayoutCommandFollowUps } from './runtime-layout-apply'

/** A new tab can follow an intentional restart. Joining another tab requires the captured PTY. */
export async function applyWindowPaneMove(
  apply: NonNullable<RuntimeStore['applyLayoutCommand']>,
  holders: WorkspaceSessionPartitionId[],
  sourceTabId: string,
  command: CommandOf<'movePaneToNewTab' | 'movePaneToTab'>,
  followUps: WindowLayoutCommandFollowUps,
  run?: LayoutCommandRunOptions
): Promise<LayoutApplyReply> {
  const { workspace, leafId } = command
  const windowDetach = command.type === 'movePaneToNewTab' ? command.windowDetach : undefined
  const startupCwd = windowDetach?.startupCwd
  let ptyId =
    command.type === 'movePaneToTab' ? command.expectedPtyId : (windowDetach?.ptyId ?? null)
  const pending = followUps.pendingPaneMove?.(workspace, sourceTabId, leafId, ptyId)
  if (pending) {
    ptyId = await pending
    if (!ptyId || (command.type === 'movePaneToTab' && ptyId !== command.expectedPtyId)) {
      return { ok: false, code: 'pty_mismatch' }
    }
  }
  let replacing = false
  const reply = await apply(
    command.type === 'movePaneToTab'
      ? command
      : {
          ...command,
          // Main mints destination tab ids; discard the window's proposed id.
          windowDetach: { ptyId, ...(startupCwd ? { startupCwd } : {}) }
        },
    holders,
    {
      ...run,
      admit: (partitions) => {
        replacing = !!followUps.isPaneReplacing?.(workspace, sourceTabId, leafId)
        return !replacing && (run?.admit?.(partitions) ?? true)
      }
    }
  )
  if (reply.ok && reply.result.tabId) {
    const move = {
      worktreeId: command.workspace,
      sourceTabId,
      targetTabId: reply.result.tabId,
      leafId: command.leafId,
      ptyId: reply.result.ptyId ?? null
    }
    // Move already committed; throwing would make the window repeat it through the legacy path.
    try {
      followUps.onPaneMoved?.(move)
    } catch (error) {
      console.warn('[layout] moved pane kept some of its old keys:', error)
    }
  }
  return replacing ? { ok: false, code: 'pty_mismatch' } : reply
}
