import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  NATIVE_CHAT_AGENT_PRESENT,
  nextNativeChatAgentPresence,
  type NativeChatAgentPresence
} from '#shared/native-chat/agent-presence/native-chat-agent-presence'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import { nativeChatAgentPresenceNotices } from './native-chat-agent-presence-notices'
import { useTranslate } from '@/i18n/use-translate'
import { useNativeChatAgentRestart } from './use-native-chat-agent-restart'
import { useNativeChatHostWatchdog } from './use-native-chat-host-watchdog'
import { useNativeChatAgentWatchdogControls } from './use-native-chat-agent-watchdog-controls'
import type { ChatAgentWatchdogState } from '#shared/native-chat/agent-presence/chat-agent-watchdog-policy'

/** An exited agent pauses sending and working state, a suspended one sending; the notices say why and what changed. */
export function useNativeChatAgentPresenceStatus(args: {
  paneKey: string
  agent: AgentType
  sessionId: string | null
  transcriptPath: string | null
  onShowTerminal?: () => void
}): { exited: boolean; sendBlocked: boolean; notices: readonly NativeChatComposerNotice[] } {
  const { paneKey, agent, sessionId, transcriptPath, onShowTerminal } = args
  const hostState = useNativeChatHostWatchdog(paneKey)
  const { presence, suspended, dismissRestart } = useNativeChatAgentPresence(
    paneKey,
    sessionId,
    transcriptPath,
    hostState
  )
  const t = useTranslate()
  const left = presence.exit ?? presence.restartFrom
  // After Orca restarts the chat knows no session; the host's watchdog saved the one its agent ran.
  const hostSessionId = hostState?.sessionId ?? null
  const resumeSessionId = left?.sessionId ?? sessionId ?? hostSessionId
  const fromHost = resumeSessionId !== null && resumeSessionId === hostSessionId
  const restart = useNativeChatAgentRestart({
    paneKey,
    agent,
    sessionId: resumeSessionId,
    // The chat's own transcript names only the session it shows.
    transcriptPath:
      (left ? (left.transcriptPath ?? null) : transcriptPath) ??
      (fromHost ? (hostState?.transcriptPath ?? null) : null),
    launchConfig: fromHost ? hostState?.launchConfig : undefined,
    shownSessionId: sessionId,
    exited: presence.exit !== null,
    onRestored: dismissRestart
  })
  const watchdog = useNativeChatAgentWatchdogControls({
    paneKey,
    state: hostState,
    // A history file that is gone seeds nothing.
    transcriptPath: hostState?.sessionFileMissing
      ? null
      : (left?.transcriptPath ?? hostState?.transcriptPath ?? transcriptPath),
    restart
  })
  const notices = useMemo(
    () =>
      nativeChatAgentPresenceNotices({
        presence,
        agent,
        sessionId,
        onShowTerminal,
        onDismissRestart: dismissRestart,
        restart,
        watchdog,
        t
      }),
    [presence, agent, sessionId, onShowTerminal, dismissRestart, restart, watchdog, t]
  )
  // A suspended agent is not an exit to restart, but text sent now would reach the shell.
  return {
    exited: presence.exit !== null,
    sendBlocked: presence.exit !== null || suspended,
    notices
  }
}

/** Whether the pane's agent still runs, from the pane's process-grade shell-foreground evidence. */
function useNativeChatAgentPresence(
  paneKey: string,
  sessionId: string | null,
  transcriptPath: string | null,
  /** A chat's host watchdog verdict; terminals have none. */
  hostState: ChatAgentWatchdogState | null = null
): { presence: NativeChatAgentPresence; suspended: boolean; dismissRestart: () => void } {
  const entry = useAppStoreKey('paneForegroundAgentByPaneKey', (byPane) => byPane[paneKey])
  const foreground = {
    gone: entry?.shellForeground === true,
    agent: entry?.agent != null,
    exitCode: entry?.exitCode ?? null,
    shellReturn: entry?.shellReturn,
    suspended: entry?.suspendedAgent === true
  }
  // `updatedAt` is stamped on this machine's receipt, so it orders against the local exit clock.
  const workingSince = useAppStoreKey('agentStatusByPaneKey', (byPane) => {
    const status = byPane.get(paneKey)
    return status?.state === 'working' ? status.updatedAt : null
  })
  const [presence, setPresence] = useState<NativeChatAgentPresence>(NATIVE_CHAT_AGENT_PRESENT)
  const { gone, agent, exitCode, shellReturn, suspended } = foreground
  // The host's watchdog saw the exit even when this window never mounted the pane's terminal.
  const hostDown = hostState !== null && hostState.phase !== 'running'
  const hostExitCode = hostState?.exit?.exitCode ?? null
  // Why an effect: stamping the exit reads the clock, which render must not.
  useEffect(() => {
    setPresence((current) =>
      nextNativeChatAgentPresence(current, {
        agentGone: gone || hostDown,
        agentRunning:
          (agent && !hostDown) ||
          (current.exit !== null && workingSince !== null && workingSince > current.exit.at),
        exitCode: exitCode ?? hostExitCode,
        shellReturn,
        suspended,
        sessionId,
        transcriptPath,
        now: Date.now()
      })
    )
  }, [
    gone,
    agent,
    exitCode,
    shellReturn,
    hostDown,
    hostExitCode,
    suspended,
    workingSince,
    sessionId,
    transcriptPath
  ])
  const dismissRestart = useCallback(
    () =>
      setPresence((current) => (current.restartFrom ? { ...current, restartFrom: null } : current)),
    []
  )
  return { presence, suspended, dismissRestart }
}
