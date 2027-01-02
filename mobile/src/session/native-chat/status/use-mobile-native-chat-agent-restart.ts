import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import {
  nativeChatAgentRestartsStop,
  nativeChatAgentSavedHistoryRead,
  nativeChatTerminalAgentRestart,
  sessionTerminalClose
} from '../../../terminal/session/mobile-session-terminal-operations'
import { isResumableTuiAgent } from '#shared/agent-session/lifecycle/agent-session-resume'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartRefusal
} from '#shared/native-chat/agent-presence/pane-agent-restart-contract'
import {
  useMobileNativeChatAgentPresence,
  type MobileNativeChatAgentPresence
} from './use-mobile-native-chat-agent-presence'

const AGENT_RESTART_READ_MS = 2_000
// Why: past this, a presence read asked afterwards that still finds the agent gone means it did not start.
const AGENT_RESTART_SETTLE_MS = 60_000
// Longer than the host's own waits: 15 s on its window, then its in-place restart.
const AGENT_RESTART_REQUEST_TIMEOUT_MS = 30_000

/** A history prompt an open attempt queued: `lost` once its reply was lost, `detached` once its chat unmounted. */
type HeldPrompt = { undo: () => void; lost?: true; detached?: true }
// Per terminal: the history prompt of the newest attempt whose outcome is still open; one prompt waits at most.
// Kept apart from the hook, which another chat reuses, so a restart there never takes this chat's prompt.
const heldPromptByTerminal = new Map<string, HeldPrompt>()

function dropHeldPrompt(terminal: string): void {
  const held = heldPromptByTerminal.get(terminal)
  heldPromptByTerminal.delete(terminal)
  held?.undo()
}

/** A restart's refusal, or Restart with history finding no history to carry. */
export type MobileNativeChatAgentRestartFailure = PaneAgentRestartRefusal | 'history_unavailable'

/** Runs first, as part of the restart: answers what to commit if the restart still goes ahead (returning its undo
 *  for a refused restart), or null to fail it (history unavailable) without starting anything. */
export type MobileNativeChatAgentRestartPrepare = () => Promise<(() => (() => void) | void) | null>

export type MobileNativeChatAgentRestartPhase =
  | { kind: 'idle' }
  /** `sessionId` is set when a running agent is replaced: done once the chat shows that session.
   *  `unconfirmed`: the reply was lost, so only the chat's state can tell whether it started. */
  | { kind: 'restarting'; mode: PaneAgentRestartMode; sessionId?: string; unconfirmed?: true }
  /** `sessionId` keeps the conversation the failed attempt targeted, so a retry asks for it again. */
  | {
      kind: 'failed'
      mode: PaneAgentRestartMode
      reason: MobileNativeChatAgentRestartFailure
      sessionId?: string
    }

export type MobileNativeChatAgentRestart = {
  phase: MobileNativeChatAgentRestartPhase
  /** The phone knows a session to name; the host can still refuse it. */
  canResume: boolean
  /** `prepare` runs first, as part of this restart; see its type. */
  restart: (mode: PaneAgentRestartMode, prepare?: MobileNativeChatAgentRestartPrepare) => void
  /** Stops the host's automatic resumes of this chat's agent. */
  stopRetrying: () => void
  /** Closes the chat's terminal, and with it the chat. */
  close: () => void
  /** Orca's saved history of the chat (stopping automatic resumes); null when the host kept none. */
  fetchSavedHistory: () => Promise<string | null>
}

/** Asks the host to restart the chat's agent in its own terminal, then waits for it to run. */
export function useMobileNativeChatAgentRestart(args: {
  client: RpcClient | null
  terminal: string | null
  agent: string | null
  /** The conversation the chat shows now. */
  shownSessionId: string | null
  tracked: MobileNativeChatAgentPresence
}): MobileNativeChatAgentRestart {
  const { client, terminal, agent, shownSessionId, tracked } = args
  const { presence, readNow, lastRead, dismissRestart } = tracked
  const exited = presence.exit !== null
  // After Orca restarts the chat knows no session; the host's watchdog saved the one its agent ran.
  const sessionId =
    presence.exit?.sessionId ??
    presence.restartFrom?.sessionId ??
    (presence.exit ? (tracked.watchdog?.sessionId ?? null) : null)
  const [phase, setPhase] = useState<MobileNativeChatAgentRestartPhase>({ kind: 'idle' })
  // Only the newest request on this terminal may report back.
  const operationRef = useRef(0)
  // A new exit drops the last failure; a restart in flight rides through its own stop; a new terminal starts clean.
  const [seen, setSeen] = useState({ exited, terminal })
  if (seen.exited !== exited || seen.terminal !== terminal) {
    setSeen({ exited, terminal })
    if (seen.terminal !== terminal || phase.kind === 'failed') {
      setPhase({ kind: 'idle' })
    }
  }
  // Why layout: an older terminal's reply must not land between this commit and a passive effect.
  useLayoutEffect(() => {
    operationRef.current += 1
  }, [terminal])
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
  // The attempt whose history is still loading; a settle (another client's recovery too) retires it before it sends.
  const preparingRef = useRef<number | null>(null)
  useLayoutEffect(() => {
    if (phase.kind !== 'restarting') {
      preparingRef.current = null
    }
  }, [phase.kind])
  const restart = useCallback(
    (mode: PaneAgentRestartMode, prepare?: MobileNativeChatAgentRestartPrepare) => {
      const operation = ++operationRef.current
      preparingRef.current = operation
      // A new attempt replaces the last one's history prompt, so the agent that comes back gets one.
      if (terminal) {
        dropHeldPrompt(terminal)
      }
      const report = (next: MobileNativeChatAgentRestartPhase): void => {
        if (operationRef.current === operation) {
          setPhase(next)
        }
      }
      // Why: a late refusal must not undo a recovery presence already saw.
      const reportReply = (next: MobileNativeChatAgentRestartPhase): void => {
        if (operationRef.current === operation) {
          setPhase((current) => (current.kind === 'restarting' ? next : current))
        }
      }
      // Why: the exit of the agent a resume replaced can move `sessionId` to that stopped one.
      const retried = phase.kind === 'failed' && mode === 'resume' ? phase.sessionId : undefined
      const target = retried ?? sessionId
      const failed = (
        reason: MobileNativeChatAgentRestartFailure
      ): MobileNativeChatAgentRestartPhase => ({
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
      // A newer action or another terminal takes over while the history loads; this one then commits nothing.
      let undo: (() => void) | void = undefined
      // Only while it still owns the prompt: a newer attempt already took it back and holds its own.
      const takeBack = (): void => {
        if (terminal && undo && heldPromptByTerminal.get(terminal)?.undo === undo) {
          dropHeldPrompt(terminal)
        }
      }
      void (prepare ? prepare().catch(() => null) : Promise.resolve(() => {}))
        .then((commit) => {
          if (operationRef.current !== operation || preparingRef.current !== operation) {
            return null
          }
          preparingRef.current = null
          if (!commit) {
            // Only while still restarting: another client may have brought the agent back meanwhile.
            reportReply(failed('history_unavailable'))
            return null
          }
          undo = commit()
          if (undo) {
            heldPromptByTerminal.set(terminal, { undo })
          }
          return nativeChatTerminalAgentRestart.request(
            client,
            { terminal, mode, agent, sessionId: target, transcriptPath: null },
            { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
          )
        })
        .then((response) => {
          if (response === null) {
            return
          }
          const verdict = nativeChatTerminalAgentRestart.interpret(response)
          const result = verdict.accepted
            ? verdict.value
            : { ok: false as const, reason: 'failed' as const }
          if (!result.ok) {
            // A refused restart takes back what it queued; the prompt would reach whichever agent comes next.
            takeBack()
            reportReply(failed(result.reason))
          }
        })
        .catch((error: unknown) => {
          // A lost reply may still have restarted the agent: the prompt stays for it, and no retry is offered
          // until the chat shows it running or a read asked after the settle wait finds it still gone.
          if (isRpcDeliveryUnknown(error)) {
            const held = heldPromptByTerminal.get(terminal)
            if (held && held.undo === undo) {
              // With the chat gone no wait is left to decide, so the prompt goes.
              if (held.detached) {
                dropHeldPrompt(terminal)
              } else {
                held.lost = true
              }
            }
            if (operationRef.current === operation) {
              setPhase((current) =>
                current.kind === 'restarting' ? { ...current, unconfirmed: true } : current
              )
            }
            return
          }
          takeBack()
          reportReply(failed('failed'))
        })
    },
    [client, terminal, agent, sessionId, phase]
  )
  useEffect(() => {
    if (phase.kind !== 'restarting') {
      return
    }
    const deadline = Date.now() + AGENT_RESTART_SETTLE_MS
    const reads = setInterval(() => {
      const read = lastRead()
      // Only a read asked after the wait that finds the agent gone offers a retry; an unanswered one proves nothing.
      if (read.askedAt < deadline || !(read.gone || read.running)) {
        readNow()
        return
      }
      if (read.running) {
        // An agent runs, though the chat does not show the session a resume named: nothing is left to restart.
        setPhase({ kind: 'idle' })
        return
      }
      // Its prompt must not wait for whichever agent comes next.
      if (terminal) {
        dropHeldPrompt(terminal)
      }
      setPhase({
        kind: 'failed',
        mode: phase.mode,
        reason: 'failed',
        ...(phase.sessionId ? { sessionId: phase.sessionId } : {})
      })
    }, AGENT_RESTART_READ_MS)
    return () => clearInterval(reads)
  }, [phase, readNow, lastRead, terminal])
  const canResume = sessionId !== null && agent !== null && isResumableTuiAgent(agent)
  // The conversation the notice offers: a host whose chat moved on cancels nothing and returns no history.
  const offeredSessionId = tracked.watchdog?.sessionId ?? null
  const stopRetrying = useCallback(() => {
    if (client && terminal) {
      void nativeChatAgentRestartsStop
        .request(
          client,
          {
            terminal,
            cancelRestart: true,
            ...(offeredSessionId ? { sessionId: offeredSessionId } : {})
          },
          { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
        )
        .then(readNow, () => {})
    }
  }, [client, terminal, readNow, offeredSessionId])
  const fetchSavedHistory = useCallback(async (): Promise<string | null> => {
    if (!client || !terminal) {
      return null
    }
    const response = await nativeChatAgentSavedHistoryRead
      .request(
        client,
        {
          terminal,
          cancelRestart: true,
          history: true,
          ...(offeredSessionId ? { sessionId: offeredSessionId } : {})
        },
        { timeoutMs: AGENT_RESTART_REQUEST_TIMEOUT_MS }
      )
      .catch(() => null)
    const verdict = response ? nativeChatAgentSavedHistoryRead.interpret(response) : null
    return verdict?.accepted ? verdict.value : null
  }, [client, terminal, offeredSessionId])
  const close = useCallback(() => {
    // Closing ends any restart still loading its history: it must not queue or restart after this.
    operationRef.current += 1
    if (client && terminal) {
      void sessionTerminalClose.request(client, { terminal }).catch(() => {})
    }
  }, [client, terminal])
  const phaseRef = useRef(phase)
  useLayoutEffect(() => {
    phaseRef.current = phase
  }, [phase])
  // Leaving the chat ends the settle wait: a restart whose reply was lost, and that the chat never saw come back,
  // drops its prompt; one the host accepted, or still answering, keeps it. Layout, so the phase read is this chat's.
  useLayoutEffect(
    () => () => {
      // A restart still preparing its history commits nothing: no prompt is queued and no restart is sent.
      operationRef.current += 1
      const held = terminal ? heldPromptByTerminal.get(terminal) : undefined
      if (terminal && held?.lost && phaseRef.current.kind === 'restarting') {
        dropHeldPrompt(terminal)
      } else if (held) {
        held.detached = true
      }
    },
    [terminal]
  )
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
    agent: args.agent,
    shownSessionId: args.sessionId,
    tracked
  })
  return useMemo(() => ({ ...tracked, restart }), [tracked, restart])
}
