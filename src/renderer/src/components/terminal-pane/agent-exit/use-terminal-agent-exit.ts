import { useCallback, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import { getLastPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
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
  const { agent, sessionId } = useAppStore(
    useShallow((state) => getLastPaneAgent(state, paneKey) ?? { agent: null, sessionId: null })
  )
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
