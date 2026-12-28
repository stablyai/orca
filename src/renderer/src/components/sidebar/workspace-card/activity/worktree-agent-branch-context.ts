import { useCallback, useMemo } from 'react'
import { appStoreActions } from '@/store/actions'
import { useNow } from '@/lib/window-activity/use-now'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { useFocusedAgentPaneKey } from './focused-agent-row-highlight'
import { useCardChatDone, type SetCardChatDone } from './use-card-chat-done'
import { useWorktreeAgentActivation } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { useWorktreeAgentSendTargets } from './use-worktree-agent-send-targets'
import type { useWorktreeAgentDisplay } from './use-worktree-agent-display'

import type { useWorktreeAgentExpansionState } from './worktree-card-agents-expansion-state'

export type SendTarget = { status: 'eligible' | 'disabled' | 'sending'; disabledReason?: string }

export type BranchContext = {
  worktreeId: string
  agentActivityDisplayMode: ReturnType<typeof useWorktreeAgentDisplay>['agentActivityDisplayMode']
  showAgentModels: boolean
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
  focusedPaneKey: string | null
  onActivate: (tabId: string, paneKey: string) => void
  onDismiss: (paneKey: string) => void
  /** Undefined where the host keeps no Done marks, and while a send target is picked. */
  onSetDone: SetCardChatDone | undefined
  targets: Map<string, SendTarget> | null
  onSend: (paneKey: string) => void
  toggleLineage: (paneKey: string) => void
  toggleIdle: (paneKey: string) => void
  now: number
}

export function useWorktreeAgentBranchContext(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  display: ReturnType<typeof useWorktreeAgentDisplay>,
  expansion: ReturnType<typeof useWorktreeAgentExpansionState>
): BranchContext {
  const focusedPaneKey = useFocusedAgentPaneKey(worktreeId)
  const onActivate = useWorktreeAgentActivation(worktreeId, executionHostId)
  const { dropAgentStatus: onDismiss, sendPromptToSidebarAgentTarget: send } = appStoreActions
  const targets = useWorktreeAgentSendTargets(worktreeId)
  const setDone = useCardChatDone(worktreeId, executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  const onSetDone = targets ? undefined : setDone
  const onSend = useCallback(
    (key: string) => {
      void send(key)
    },
    [send]
  )
  const { toggleLineageParent: toggleLineage, toggleIdleChildGroup: toggleIdle } = expansion
  const compact = display.agentActivityDisplayMode === 'compact'
  const now = useNow(30_000, !compact)
  const context = useMemo(
    () => ({
      worktreeId,
      agentActivityDisplayMode: display.agentActivityDisplayMode,
      showAgentModels: display.showAgentModels,
      expansion,
      focusedPaneKey,
      onActivate,
      onDismiss,
      onSetDone,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now
    }),
    [
      worktreeId,
      display.agentActivityDisplayMode,
      display.showAgentModels,
      expansion,
      focusedPaneKey,
      onActivate,
      onDismiss,
      onSetDone,
      targets,
      onSend,
      toggleLineage,
      toggleIdle,
      now
    ]
  )
  return context
}
