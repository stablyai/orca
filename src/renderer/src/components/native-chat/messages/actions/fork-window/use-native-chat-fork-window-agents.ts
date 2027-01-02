import { useEffect, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import {
  detectAgentSessionContinuationAgents,
  explicitChatOpens
} from '@/lib/agent-session/launch/continuation/launch-agent-session-continuation'
import { chatProviderAgents } from '@/runtime/native-chat/agent-catalogs/chat-provider-agents'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { isTuiAgentEnabled } from '#shared/agent-launch/catalog/tui-agent-selection'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { useAgentMenuLaunchFacts } from '@/lib/agent-session/launch/routing/agent-menu-launch-facts'
import { useHostAgentMenuSettings } from '@/runtime/agent-launch-settings/use-host-agent-launch-preferences'
import { workspaceKindForWorktreeId } from '#shared/agent-launch/contracts/workspace-launch-kind'

export type NativeChatForkAgents = {
  /** The chat's own agent first, then the enabled agents the workspace's host can start. */
  agents: TuiAgent[]
  /** The agents that open as a chat there; null until detection answers. */
  chatAgents: readonly TuiAgent[] | null
  /** The agents whose CLI the host found; null until detection answers. */
  cliAgents: readonly TuiAgent[] | null
  detecting: boolean
}

type Found = {
  worktreeId: string
  /** The destination runtime it was read from; a restart there answers again. */
  runtime: string
  cli: readonly TuiAgent[]
  chat: readonly TuiAgent[]
}

/** Agents a fork into `worktreeId` can start; only the chat's own agent until detection answers. */
export function useNativeChatForkAgents(
  worktreeId: string | null,
  sourceAgent: TuiAgent
): NativeChatForkAgents {
  const desktopSettings = useAppStoreKey('settings')
  // The continuation's rule, kept current: the destination's disabled list, this computer's while it inherits.
  const hostFacts = useAgentMenuLaunchFacts(
    worktreeId ? { kind: workspaceKindForWorktreeId(worktreeId), worktreeId } : { kind: 'floating' }
  )
  const host = useHostAgentMenuSettings(hostFacts, desktopSettings, true, false)
  const disabled = (host.inherited ? desktopSettings : host.settings)?.disabledTuiAgents
  const runtime = hostFacts
    ? JSON.stringify([hostFacts.executionHostId, hostFacts.pairingRevision, hostFacts.runtimeId])
    : ''
  const [found, setFound] = useState<Found | null>(null)
  useEffect(() => {
    if (!worktreeId) {
      return
    }
    const abort = new AbortController()
    detectAgentSessionContinuationAgents(worktreeId, abort.signal).then(
      (choices) => {
        if (abort.signal.aborted) {
          return
        }
        const state = useAppStore.getState()
        const hostId = getResolvedExecutionHostIdForWorktree(state, worktreeId)
        const chats = hostId ? chatProviderAgents(hostId, state.runtimeStatusByEnvironmentId) : []
        setFound({
          worktreeId,
          runtime,
          cli: choices.detected ?? [],
          // A fork's chat is picked outright, so the agents' default surface doesn't hide one.
          chat: chats.filter(
            (agent) =>
              choices.offered.includes(agent) ||
              explicitChatOpens(agent, worktreeId, choices.detected ?? null)
          )
        })
      },
      (error: unknown) => {
        if (!abort.signal.aborted) {
          console.warn('Agent detection for a chat fork failed', error)
          setFound({ worktreeId, runtime, cli: [], chat: [] })
        }
      }
    )
    return () => abort.abort()
  }, [worktreeId, runtime])
  const current =
    found && found.worktreeId === worktreeId && found.runtime === runtime ? found : null
  const others = getAgentCatalog()
    .map((agent) => agent.id)
    .filter(
      (agent) =>
        agent !== sourceAgent &&
        isTuiAgentEnabled(agent, disabled) &&
        (current?.cli.includes(agent) || current?.chat.includes(agent))
    )
  return {
    agents: [sourceAgent, ...others],
    chatAgents: current?.chat ?? null,
    cliAgents: current?.cli ?? null,
    detecting: worktreeId !== null && current === null
  }
}
