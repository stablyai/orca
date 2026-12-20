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
  if (processAgent && processAgent !== seenProcessAgent) {
    setSeenProcessAgent(processAgent)
  }
  const agent = last.agent ?? seenProcessAgent
  const sessionId = last.agent ? last.sessionId : null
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
