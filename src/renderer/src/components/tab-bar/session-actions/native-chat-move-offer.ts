import { useEffect, useState } from 'react'
import { useAppStore } from '@/store/index'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/chat-move/orca-chat-move'
import type { NativeChatTabSession } from './tab-session-history-switch'

/** Only Claude and Codex chats resume by id from another folder. */
const MOVABLE_AGENTS = ['claude', 'codex'] as const

export type NativeChatMoveOffer = {
  hostId: ExecutionHostId
  agent: (typeof MOVABLE_AGENTS)[number]
}

/** What the tab menu's Move to Project needs, or null while the chat can't move from its tab:
 *  an agent that can't resume elsewhere, or a host that can't stop an open chat to move it.
 *  A remote host is asked again each time the menu opens: it may have reconnected or updated. */
export function useNativeChatMoveOffer(
  worktreeId: string,
  unifiedTabId: string,
  nativeChat: NativeChatTabSession | undefined,
  menuOpen: boolean
): NativeChatMoveOffer | null {
  const agent = MOVABLE_AGENTS.find((candidate) => candidate === nativeChat?.agent)
  // The chat's own host, as its tab records it; the workspace's host only when the tab names none.
  const hostId = useAppStore(
    (state) =>
      state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === unifiedTabId)
        ?.executionHostId ??
      getAiVaultResumeWorkspaceExecutionHostId(state, worktreeId) ??
      LOCAL_EXECUTION_HOST_ID
  )
  // Keyed by host, so a tab that changes host never shows the old host's answer.
  const [proof, setProof] = useState<{ hostId: ExecutionHostId; canMove: boolean } | null>(null)
  const runtimeHost = parseRoutableExecutionHostId(hostId)
  const environmentId = runtimeHost?.kind === 'runtime' ? runtimeHost.environmentId : null
  useEffect(() => {
    // A closed menu shows nothing, so the host is asked only when it opens.
    if (!environmentId || !menuOpen) {
      return
    }
    let current = true
    void runtimeEnvironmentSupportsCapability(
      environmentId,
      AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY
    )
      .then((canMove) => current && setProof({ hostId, canMove }))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [hostId, environmentId, menuOpen])
  const hostCanMove =
    hostId === LOCAL_EXECUTION_HOST_ID || (proof?.hostId === hostId && proof.canMove)
  return agent && hostCanMove ? { hostId, agent } : null
}
