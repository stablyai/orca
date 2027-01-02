import type { useWorktreeAgentDisplay } from './use-worktree-agent-display'

import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ThreadRowLook } from './worktree-card-thread-row'
import type { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'

export type SendTarget = { status: 'eligible' | 'disabled' | 'sending'; disabledReason?: string }

export type BranchContext = {
  worktreeId: string
  hostId: ExecutionHostId | undefined
  agentActivityDisplayMode: ReturnType<typeof useWorktreeAgentDisplay>['agentActivityDisplayMode']
  showAgentModels: boolean
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
  focusedPaneKey: string | null
  /** A bot's fixed Home chat, which nothing closes. */
  homePaneKey: string | null
  onActivate: (tabId: string, paneKey: string) => void
  onDismiss: (paneKey: string) => void
  targets: Map<string, SendTarget> | null
  onSend: (paneKey: string) => void
  toggleLineage: (paneKey: string) => void
  toggleIdle: (paneKey: string) => void
  now: number
  /** Draws each root as a card of its own, for a shared folder that has no card. */
  threads?: ThreadRowLook
}
