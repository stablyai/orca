import type { useAppStore } from '@/store'
import type {
  AgentCompletionCoordinator,
  AgentCompletionStatusSnapshot
} from '@/components/terminal-pane/agent-completion/agent-completion-coordinator-types'

export type CoordinatorEntry = {
  worktreeId: string
  ptyId: string | null
  ownerWindowClosed?: boolean
  coordinator: AgentCompletionCoordinator
}

export type StoreSnapshot = ReturnType<typeof useAppStore.getState>
export type PaneCoordinatorLivenessSnapshot = Pick<
  StoreSnapshot,
  'tabsByWorktree' | 'ptyIdsByTabId' | 'terminalLayoutsByTabId' | 'suppressedPtyExitIds'
>

export type HookCompletionObservation = {
  paneKey: string
  worktreeId: string
  payload: AgentCompletionStatusSnapshot
  seedOnly?: boolean
  observeOnly?: boolean
  ownerWindowClosed?: boolean
  /** A hidden window's woken mirror saw the host end this turn or ask for input since the hide. */
  hostAttestedEdge?: boolean
  onUnannouncedAttention?: () => void
}
