import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  nativeChatAgentRestartsStop,
  nativeChatAgentSavedHistoryRead,
  nativeChatTerminalAgentRestart,
  sessionTerminalClose
} from '../../../terminal/session/mobile-session-terminal-operations'
import { isResumableTuiAgent } from '../../../../../src/shared/agent-session/lifecycle/agent-session-resume'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartRefusal
} from '../../../../../src/shared/native-chat/agent-presence/pane-agent-restart-contract'
import {
  useMobileNativeChatAgentPresence,
  type MobileNativeChatAgentPresence
} from './use-mobile-native-chat-agent-presence'

const AGENT_RESTART_READ_MS = 2_000
// Why: past this the agent never reported back; the notice keeps its buttons for another try.
const AGENT_RESTART_SETTLE_MS = 60_000
// Longer than the host's own waits: 15 s on its window, then its in-place restart.
const AGENT_RESTART_REQUEST_TIMEOUT_MS = 30_000
/** Each chat's newest restart attempt, by pane (kept across an in-place restart's new terminal), outliving
 *  navigation: only it may launch or hold its history prompt, and any later choice in that chat withdraws that prompt
 *  if unsent. Another chat's choice leaves it. */
const newestAttemptByChat = new Map<string, { withdrawHistory?: () => void }>()
/** Each session's transcript the watchdog reported, so a session a successor replaced can still be resumed by path. */
const transcriptPathBySession = new Map<string, string>()

export type MobileNativeChatAgentRestartPhase =
  | { kind: 'idle' }
  /** `sessionId` is set when a running agent is replaced: done once the chat shows that session. */
  | { kind: 'restarting'; mode: PaneAgentRestartMode; sessionId?: string }
  /** `sessionId` keeps the conversation the failed attempt targeted, so a retry asks for it again. */
  | {
      kind: 'failed'
      mode: PaneAgentRestartMode
      reason: PaneAgentRestartRefusal
      sessionId?: string
    }

export type MobileNativeChatAgentRestart = {
  phase: MobileNativeChatAgentRestartPhase
  /** The phone knows a session to name; the host can still refuse it. */
  canResume: boolean
  restart: (mode: PaneAgentRestartMode, history?: MobileNativeChatAgentRestartHistory) => void
  /** Stops the host's automatic resumes of this chat's agent. */
  stopRetrying: () => void
  /** Closes the chat's terminal, and with it the chat. */
  close: () => void
  /** Orca's saved history of the chat (stopping automatic resumes); null when the host kept none. */
  fetchSavedHistory: () => Promise<string | null>
}

/** Restart with history: the prompt is read first, held only for a restart that still runs, and without it nothing
 *  restarts (starting without the history is the separate Start fresh). */
export type MobileNativeChatAgentRestartHistory = {
  read: () => Promise<string | null>
  hold: (prompt: string) => () => void
}

/** Asks the host to restart the chat's agent in its own terminal, then waits for it to run. */
export function useMobileNativeChatAgentRestart(args: {
  client: RpcClient | null
  terminal: string | null
  /** The chat's pane, which an in-place restart keeps while its terminal handle changes. */
  pane: string | null
  agent: string | null
  /** The conversation the chat shows now. */
  shownSessionId: string | null
  tracked: MobileNativeChatAgentPresence
}): MobileNativeChatAgentRestart {
  const { client, terminal, pane, agent, shownSessionId, tracked } = args
  const { presence, readNow, dismissRestart } = tracked
  const exited = presence.exit !== null
  // After Orca restarts the chat knows no session; the host's watchdog saved the one its agent ran.
  const sessionId =
    presence.exit?.sessionId ??
    presence.restartFrom?.sessionId ??
    (presence.exit ? (tracked.watchdog?.sessionId ?? null) : null)
  const watchdogSession = tracked.watchdog?.sessionId
  const watchdogTranscript = tracked.watchdog?.transcriptPath
  useEffect(() => {
    if (watchdogSession && watchdogTranscript) {
      transcriptPathBySession.set(watchdogSession, watchdogTranscript)
    }
  }, [watchdogSession, watchdogTranscript])
  const [phase, setPhase] = useState<MobileNativeChatAgentRestartPhase>({ kind: 'idle' })
  // Only the newest request on this terminal may report back.
  const operationRef = useRef(0)
  // A new exit drops the last failure; a restart in flight rides through its own stop and new handle; another pane
  // starts clean.
  const [seen, setSeen] = useState({ exited, pane })
  if (seen.exited !== exited || seen.pane !== pane) {
    setSeen({ exited, pane })
    if (seen.pane !== pane || phase.kind === 'failed') {
      setPhase({ kind: 'idle' })
    }
  }
  // Why layout: another pane's reply must not land between this commit and a passive effect.
  useLayoutEffect(() => {
    operationRef.current += 1
  }, [pane])
  const settled =
    phase.kind === 'restarting' &&
    !exited &&
    (phase.sessionId === undefined || phase.sessionId === shownSessionId)
  // Both setters belong to this component's own hooks, so they may run during render.
  if (settled) {
    setPhase({ kind: 'idle' })
    if (phase.sessionId !== undefined) {
      dismissRestart()
    }
  }
  const restart = useCallback(
    (mode: PaneAgentRestartMode, history?: MobileNativeChatAgentRestartHistory) => {
      const operation = ++operationRef.current
      const attempt: { withdrawHistory?: () => void } = {}
      const chat = pane ?? terminal
      if (chat) {
        newestAttemptByChat.get(chat)?.withdrawHistory?.()
        newestAttemptByChat.set(chat, attempt)
      }
      const isCurrent = (): boolean => !!chat && newestAttemptByChat.get(chat) === attempt
      const report = (next: MobileNativeChatAgentRestartPhase): void => {
        if (operationRef.current === operation) {
          setPhase(next)
        }
      }
      // Why: the exit of the agent a resume replaced can move `sessionId` to that stopped one.
      const retried = phase.kind === 'failed' && mode === 'resume' ? phase.sessionId : undefined
      const target = retried ?? sessionId
      // A named resume keeps its target through a failure, even when the stop it caused moved `sessionId`.
      const failed = (reason: PaneAgentRestartRefusal): MobileNativeChatAgentRestartPhase => ({
        kind: 'failed',
        mode,
        reason,
        ...(mode === 'resume' && target ? { sessionId: target } : {})
      })
      if (!client || !terminal || !agent) {
        report(failed('pane_unavailable'))
        return
      }
      // A named resume waits for its own session, exited or not; a fresh start takes any new one.
      report(
        mode === 'resume' && target
          ? { kind: 'restarting', mode, sessionId: target }
          : { kind: 'restarting', mode }
      )
      const run = (): Promise<boolean> =>
        nativeChatTerminalAgentRestart
          .request(
            client,
            {
              terminal,
              mode,
              agent,
              sessionId: target,
              transcriptPath: target ? (transcriptPathBySession.get(target) ?? null) : null
            },
            { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
          )
          .then((response) => {
            const verdict = nativeChatTerminalAgentRestart.interpret(response)
            const result = verdict.accepted
              ? verdict.value
              : { ok: false as const, reason: 'failed' as const }
            if (!result.ok) {
              report(failed(result.reason))
            }
            return result.ok
          })
      void (
        history
          ? history.read().then((prompt) => {
              if (!isCurrent()) {
                return undefined
              }
              if (!prompt) {
                report(failed('no_history'))
                return undefined
              }
              // Held once the host started the replacement, so no other agent in the terminal receives it.
              return run().then((ok) => {
                if (ok && isCurrent()) {
                  attempt.withdrawHistory = history.hold(prompt)
                }
              })
            })
          : run()
      ).catch(() => report(failed('failed')))
    },
    [client, terminal, pane, agent, sessionId, phase]
  )
  useEffect(() => {
    if (phase.kind !== 'restarting') {
      return
    }
    const reads = setInterval(readNow, AGENT_RESTART_READ_MS)
    const settle = setTimeout(
      () =>
        setPhase({
          kind: 'failed',
          mode: phase.mode,
          reason: 'failed',
          ...(phase.sessionId ? { sessionId: phase.sessionId } : {})
        }),
      AGENT_RESTART_SETTLE_MS
    )
    return () => {
      clearInterval(reads)
      clearTimeout(settle)
    }
  }, [phase, readNow])
  const canResume = sessionId !== null && agent !== null && isResumableTuiAgent(agent)
  const stopRetrying = useCallback(() => {
    if (client && terminal) {
      void nativeChatAgentRestartsStop
        .request(
          client,
          { terminal, cancelRestart: true },
          { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
        )
        .then(readNow, () => {})
    }
  }, [client, terminal, readNow])
  const fetchSavedHistory = useCallback(async (): Promise<string | null> => {
    if (!client || !terminal) {
      return null
    }
    const response = await nativeChatAgentSavedHistoryRead
      .request(
        client,
        { terminal, cancelRestart: true, history: true },
        { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
      )
      .catch(() => null)
    const verdict = response ? nativeChatAgentSavedHistoryRead.interpret(response) : null
    return verdict?.accepted ? verdict.value : null
  }, [client, terminal])
  const close = useCallback(() => {
    if (client && terminal) {
      void sessionTerminalClose.request(client, { terminal }).catch(() => {})
    }
  }, [client, terminal])
  return useMemo(
    () => ({ phase, canResume, restart, stopRetrying, close, fetchSavedHistory }),
    [phase, canResume, restart, stopRetrying, close, fetchSavedHistory]
  )
}

/** The chat's agent presence, with the restart its notice offers. */
export function useMobileNativeChatTrackedAgent(
  args: Parameters<typeof useMobileNativeChatAgentPresence>[0] & { agent: string | null }
): MobileNativeChatAgentPresence {
  const tracked = useMobileNativeChatAgentPresence(args)
  const restart = useMobileNativeChatAgentRestart({
    client: args.client,
    terminal: args.terminal,
    pane: args.pane,
    agent: args.agent,
    shownSessionId: args.sessionId,
    tracked
  })
  return useMemo(() => ({ ...tracked, restart }), [tracked, restart])
}
