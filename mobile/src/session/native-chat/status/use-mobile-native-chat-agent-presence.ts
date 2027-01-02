import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { nativeChatTerminalAgentRunningRead } from '../../../terminal/session/mobile-session-terminal-operations'
import type { MobileChatAgentWatchdog } from '../../../terminal/host-operations/terminal-reply-schema'
import type { MobileNativeChatAgentRestart } from './use-mobile-native-chat-agent-restart'
import {
  NATIVE_CHAT_AGENT_PRESENT,
  nextNativeChatAgentPresence,
  type NativeChatAgentPresence
} from '#shared/native-chat/agent-presence/native-chat-agent-presence'

const AGENT_PRESENCE_POLL_MS = 10_000
const HOST_RESTART_POLL_MS = 3_000
const AGENT_PRESENCE_READ_TIMEOUT_MS = 5_000
// Why: a launching agent can read as a bare shell once; an agent seen running needs no second look.
const UNSEEN_AGENT_GONE_READS = 2

export type MobileNativeChatAgentPresenceRead = { askedAt: number; running: boolean; gone: boolean }

export type MobileNativeChatAgentPresence = {
  presence: NativeChatAgentPresence
  dismissRestart: () => void
  /** Asks the host again now, e.g. while a restart waits for the agent. */
  readNow: () => void
  /** The newest answered read: when it was asked, and whether it found the agent running or gone. */
  lastRead: () => MobileNativeChatAgentPresenceRead
  restart?: MobileNativeChatAgentRestart
  /** The host's watchdog: why the agent left and whether it is resuming it; null on older hosts. */
  watchdog: MobileChatAgentWatchdog | null
}

/** Asks the host whether an agent still runs in a terminal chat's pane, while the chat is shown. */
export function useMobileNativeChatAgentPresence(args: {
  client: RpcClient | null
  /** The chat's terminal; null for structured chats. */
  terminal: string | null
  /** Reads only while the chat is shown and its host is reachable. */
  active: boolean
  /** Changes when the pane's agent state or session does, prompting a fresh read. */
  statusKey: string
  sessionId: string | null
}): MobileNativeChatAgentPresence {
  const { client, terminal, active, statusKey } = args
  const [presence, setPresence] = useState<NativeChatAgentPresence>(NATIVE_CHAT_AGENT_PRESENT)
  const [watchdog, setWatchdog] = useState<MobileChatAgentWatchdog | null>(null)
  const sessionIdRef = useRef(args.sessionId)
  useLayoutEffect(() => {
    sessionIdRef.current = args.sessionId
  }, [args.sessionId])
  const readsRef = useRef({ terminal, seenRunning: false, goneReads: 0 })
  const readNowRef = useRef<() => void>(() => {})
  const lastReadRef = useRef<MobileNativeChatAgentPresenceRead>({
    askedAt: 0,
    running: false,
    gone: false
  })
  const [trackedTerminal, setTrackedTerminal] = useState(terminal)
  if (trackedTerminal !== terminal) {
    setTrackedTerminal(terminal)
    setPresence(NATIVE_CHAT_AGENT_PRESENT)
    setWatchdog(null)
  }

  useEffect(() => {
    if (!client || !terminal || !active) {
      return
    }
    if (readsRef.current.terminal !== terminal) {
      readsRef.current = { terminal, seenRunning: false, goneReads: 0 }
    }
    let disposed = false
    // Reads overlap while a restart polls; an older answer must not overwrite a newer one.
    let issuedReads = 0
    let appliedRead = 0
    const read = async (): Promise<void> => {
      const sequence = ++issuedReads
      const askedAt = Date.now()
      // The exit names the session this read covered, not one the chat switched to meanwhile.
      const sessionId = sessionIdRef.current
      let running: boolean
      let chatAgent: MobileChatAgentWatchdog | null
      let suspended: boolean
      try {
        const response = await nativeChatTerminalAgentRunningRead.request(
          client,
          { terminal },
          { timeoutMs: AGENT_PRESENCE_READ_TIMEOUT_MS }
        )
        const verdict = nativeChatTerminalAgentRunningRead.interpret(response)
        if (!verdict.accepted) {
          return
        }
        running = verdict.value.running
        chatAgent = verdict.value.chatAgent
        suspended = verdict.value.suspended
      } catch {
        // An unanswered read is no evidence either way.
        return
      }
      const reads = readsRef.current
      if (disposed || reads.terminal !== terminal || sequence < appliedRead) {
        return
      }
      appliedRead = sequence
      reads.goneReads = running ? 0 : reads.goneReads + 1
      reads.seenRunning ||= running
      // The host's watchdog saw the exit itself: no second read needed, and its code names the cause.
      const hostSawExit = chatAgent !== null && chatAgent.phase !== 'running'
      const agentGone =
        !suspended &&
        (hostSawExit ||
          (!running && reads.goneReads >= (reads.seenRunning ? 1 : UNSEEN_AGENT_GONE_READS)))
      lastReadRef.current = { askedAt, running: running && !hostSawExit, gone: agentGone }
      setWatchdog(chatAgent)
      // The watchdog's exit names the session that ended; the phone's own one stands in without it.
      const exitedSession = hostSawExit && chatAgent?.sessionId ? chatAgent : null
      setPresence((current) =>
        nextNativeChatAgentPresence(current, {
          agentGone,
          agentRunning: running && !hostSawExit,
          // A Ctrl+Z'd agent still holds its session: no exit to offer a Resume for.
          ...(suspended ? { suspended: true } : {}),
          ...(chatAgent?.exit ? { exitCode: chatAgent.exit.exitCode } : {}),
          sessionId: exitedSession?.sessionId ?? sessionId,
          ...(exitedSession?.transcriptPath
            ? { transcriptPath: exitedSession.transcriptPath }
            : {}),
          ...(exitedSession ? { hostNamedExit: true } : {}),
          now: Date.now()
        })
      )
    }
    readNowRef.current = () => void read()
    void read()
    const timer = setInterval(() => void read(), AGENT_PRESENCE_POLL_MS)
    return () => {
      disposed = true
      readNowRef.current = () => {}
      clearInterval(timer)
    }
  }, [client, terminal, active, statusKey])

  const dismissRestart = useCallback(
    () =>
      setPresence((current) => (current.restartFrom ? { ...current, restartFrom: null } : current)),
    []
  )
  const readNow = useCallback(() => readNowRef.current(), [])
  const lastRead = useCallback(() => lastReadRef.current, [])
  // While the host resumes the agent, look more often so sending reopens soon after it is back.
  const hostRestarting = watchdog?.phase === 'restarting'
  useEffect(() => {
    if (!hostRestarting || !active) {
      return
    }
    const timer = setInterval(() => readNowRef.current(), HOST_RESTART_POLL_MS)
    return () => clearInterval(timer)
  }, [hostRestarting, active])
  return useMemo(
    () => ({ presence, dismissRestart, readNow, lastRead, watchdog }),
    [presence, dismissRestart, readNow, lastRead, watchdog]
  )
}
