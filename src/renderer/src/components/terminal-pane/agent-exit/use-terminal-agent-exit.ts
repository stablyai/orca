import { useCallback, useMemo, useState } from 'react'
import { useAppStoreEntry, useAppStoreKey } from '@/store/use-app-store-keys'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { lastPaneAgentOf } from '@/lib/agent-session/resume/pane-agent-restart'
import { useNativeChatAgentPresence } from '../../native-chat/session/status/use-native-chat-agent-presence'
import {
  useNativeChatAgentRestart,
  type NativeChatAgentRestart
} from '../../native-chat/session/status/use-native-chat-agent-restart'
import type { NativeChatAgentExit } from '../../../../../shared/native-chat/agent-presence/native-chat-agent-presence'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

export type TerminalAgentExit = {
  agent: TuiAgent
  exit: NativeChatAgentExit
  restart: NativeChatAgentRestart
  dismiss: () => void
}

/** The agent that left this terminal's shell in the foreground, with the restart that brings it back. */
export function useTerminalAgentExit(paneKey: string): TerminalAgentExit | null {
  // Only this pane's row: a selector over the whole map re-rendered every terminal on any agent's update.
  const entry = useAppStoreKey('agentStatusByPaneKey', (statuses) => statuses.get(paneKey))
  const last = useMemo(
    () => lastPaneAgentOf(paneKey, entry) ?? { agent: null, sessionId: null },
    [entry, paneKey]
  )
  // A hookless agent has no status row: kept from its process read, so its exit offers a fresh start.
  const processAgent = useAppStoreEntry('paneForegroundAgentByPaneKey', paneKey, (foreground) =>
    foreground?.agent &&
    !foreground.shellForeground &&
    foreground.agentEvidence === 'process-read' &&
    isTuiAgent(foreground.agent)
      ? foreground.agent
      : null
  )
  const [seenProcessAgent, setSeenProcessAgent] = useState<TuiAgent | null>(null)
  const liveAgent = entry?.agentType
  if (
    processAgent &&
    processAgent !== seenProcessAgent &&
    (!liveAgent || liveAgent === processAgent)
  ) {
    setSeenProcessAgent(processAgent)
  } else if (liveAgent && seenProcessAgent && liveAgent !== seenProcessAgent) {
    // A hooked agent ran after it: the process read is older than the row now.
    setSeenProcessAgent(null)
  }
  // With no live row, a different agent read from the process is newer than the remembered one: it ran last,
  // and no session of the remembered agent belongs to it.
  const processWins = !entry && seenProcessAgent !== null && seenProcessAgent !== last.agent
  const agent = processWins ? seenProcessAgent : (last.agent ?? seenProcessAgent)
  const sessionId = processWins || !last.agent ? null : last.sessionId
  const { presence, dismissRestart } = useNativeChatAgentPresence(paneKey, sessionId, null)
  const exit = presence.exit
  const restart = useNativeChatAgentRestart({
    paneKey,
    agent: agent ?? '',
    sessionId: exit?.sessionId ?? sessionId,
    transcriptPath: exit?.transcriptPath ?? null,
    shownSessionId: sessionId,
    exited: exit !== null,
    onRestored: dismissRestart
  })
  const [dismissedAt, setDismissedAt] = useState<number | null>(null)
  const exitAt = exit?.at ?? null
  const dismiss = useCallback(() => setDismissedAt(exitAt), [exitAt])
  // A pane with no known agent is a plain shell: its commands returning are no agent exit.
  if (!agent || !exit || exit.at === dismissedAt) {
    return null
  }
  return { agent, exit, restart, dismiss }
}
