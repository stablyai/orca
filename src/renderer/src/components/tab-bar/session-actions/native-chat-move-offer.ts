import { useEffect, useState } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { getAiVaultResumeWorkspaceExecutionHostId } from '@/lib/agent-session/resume/history/ai-vault-resume-target'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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
  /** The pairing that offered the move. The move is pinned to it, so a host re-paired to
   *  another machine while the dialog is open refuses it. */
  pairingRevision?: number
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
  const hostId = useAppStoreFields(
    ['unifiedTabsByWorktree', 'folderWorkspaces', 'projectGroups', 'repos', 'worktreesByRepo'],
    (state) =>
      state.unifiedTabsByWorktree[worktreeId]?.find((tab) => tab.id === unifiedTabId)
        ?.executionHostId ??
      getAiVaultResumeWorkspaceExecutionHostId(state, worktreeId) ??
      LOCAL_EXECUTION_HOST_ID
  )
  // Keyed by host, so a tab that changes host never shows the old host's answer.
  const [proof, setProof] = useState<{
    hostId: ExecutionHostId
    canMove: boolean
    pairingRevision: number
  } | null>(null)
  // A menu that opens again waits for its own check: the last answer may name an older pairing.
  // While the menu is closed the accepted answer stays, so an open dialog keeps its pairing.
  const [menuWasOpen, setMenuWasOpen] = useState(menuOpen)
  if (menuOpen !== menuWasOpen) {
    setMenuWasOpen(menuOpen)
    if (menuOpen) {
      setProof(null)
    }
  }
  // Bumped when the host catalog publishes, so a host listed late is asked again.
  const [published, setPublished] = useState(0)
  const runtimeHost = parseRoutableExecutionHostId(hostId)
  const environmentId = runtimeHost?.kind === 'runtime' ? runtimeHost.environmentId : null
  useEffect(() => {
    if (!environmentId || !menuOpen) {
      return
    }
    return onRuntimeEnvironmentRevisionsPublished(() => setPublished((count) => count + 1))
  }, [environmentId, menuOpen])
  useEffect(() => {
    // A closed menu shows nothing, so the host is asked only when it opens.
    if (!environmentId || !menuOpen) {
      return
    }
    // Read before the ask, so the offer names the pairing that answered it. A host the catalog
    // has not published yet has no pairing to pin the move to: no offer until it is published.
    const pairingRevision = getRuntimeEnvironmentRevision(environmentId)
    if (pairingRevision === undefined) {
      return
    }
    let current = true
    void runtimeEnvironmentSupportsCapability(
      environmentId,
      AGENT_SESSION_MOVE_OPEN_RUNTIME_CAPABILITY
    )
      .then((canMove) => current && setProof({ hostId, canMove, pairingRevision }))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [hostId, environmentId, menuOpen, published])
  if (!agent) {
    return null
  }
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    return { hostId, agent }
  }
  return proof?.hostId === hostId && proof.canMove
    ? { hostId, agent, pairingRevision: proof.pairingRevision }
    : null
}
