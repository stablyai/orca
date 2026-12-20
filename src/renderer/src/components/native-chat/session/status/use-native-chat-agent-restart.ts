import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { canResumePaneAgent, restartPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartRefusal
} from '../../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { SleepingAgentLaunchConfig } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'

// Why: past this the agent never reported back; the notice keeps its buttons for another try.
const AGENT_RESTART_SETTLE_MS = 60_000

/** A restart's refusal, or Restart with history finding no history to carry. */
export type NativeChatAgentRestartFailure = PaneAgentRestartRefusal | 'history_unavailable'

/** Runs first, as part of the restart: answers what to commit if the restart still goes ahead (returning its undo
 *  for a refused restart), or null to fail it (history unavailable) without starting anything. */
export type NativeChatAgentRestartPrepare = () => Promise<(() => (() => void) | void) | null>

export type NativeChatAgentRestartPhase =
  | { kind: 'idle' }
  /** `sessionId` is set when a running agent is replaced: done once the chat shows that session. */
  | { kind: 'restarting'; mode: PaneAgentRestartMode; sessionId?: string }
  /** `sessionId` keeps the conversation the failed attempt targeted, so a retry asks for it again. */
  | {
      kind: 'failed'
      mode: PaneAgentRestartMode
      reason: NativeChatAgentRestartFailure
      sessionId?: string
    }

export type NativeChatAgentRestart = {
  phase: NativeChatAgentRestartPhase
  canResume: boolean
  /** `prepare` runs first, as part of this restart; see its type. */
  restart: (mode: PaneAgentRestartMode, prepare?: NativeChatAgentRestartPrepare) => void
}

/** Resume or start the pane's agent again in place; settles when the chat sees it running. */
export function useNativeChatAgentRestart(args: {
  paneKey: string
  agent: string
  /** The conversation to bring back: the exited one, or the one a restart left behind. */
  sessionId: string | null
  transcriptPath: string | null
  /** The host's saved recipe for `sessionId`, when the pane no longer knows how it was launched. */
  launchConfig?: SleepingAgentLaunchConfig
  /** The conversation the chat shows now. */
  shownSessionId: string | null
  /** The chat sees no running agent. */
  exited: boolean
  /** The conversation is back; any note about the session it replaced is stale. */
  onRestored: () => void
}): NativeChatAgentRestart {
  const {
    paneKey,
    agent,
    sessionId,
    transcriptPath,
    launchConfig,
    shownSessionId,
    exited,
    onRestored
  } = args
  const [phase, setPhase] = useState<NativeChatAgentRestartPhase>({ kind: 'idle' })
  const operationRef = useRef(0)
  // A new exit starts without the last one's failure; a restart in flight rides through its own stop.
  const [seenExited, setSeenExited] = useState(exited)
  if (seenExited !== exited) {
    setSeenExited(exited)
    if (phase.kind === 'failed') {
      setPhase({ kind: 'idle' })
    }
  }
  const settled =
    phase.kind === 'restarting' &&
    !exited &&
    (phase.sessionId === undefined || phase.sessionId === shownSessionId)
  // Both setters belong to this component's own hooks, so they may run during render.
  if (settled) {
    setPhase({ kind: 'idle' })
    if (phase.sessionId !== undefined) {
      onRestored()
    }
  }
  const canResume = useMemo(
    () => canResumePaneAgent({ paneKey, agent, sessionId, transcriptPath }),
    [paneKey, agent, sessionId, transcriptPath]
  )
  const restart = useCallback(
    (mode: PaneAgentRestartMode, prepare?: NativeChatAgentRestartPrepare) => {
      // Why: the exit of the agent a resume replaced can move `sessionId` to that stopped one.
      const retried = phase.kind === 'failed' && mode === 'resume' ? phase.sessionId : undefined
      const target = retried ?? sessionId
      const operation = ++operationRef.current
      // A named resume waits for its own session, exited or not; a fresh start takes any new one.
      setPhase(
        mode === 'resume' && target
          ? { kind: 'restarting', mode, sessionId: target }
          : { kind: 'restarting', mode }
      )
      // A newer restart (or Start fresh while the history loads) takes over; this one then commits nothing.
      const current = (): boolean => operationRef.current === operation
      let undo: (() => void) | void = undefined
      void (prepare ? prepare().catch(() => null) : Promise.resolve(() => {}))
        .then((commit) => {
          if (!current()) {
            return null
          }
          if (!commit) {
            // Only while still restarting: the agent may have come back another way meanwhile.
            setPhase((now) =>
              now.kind === 'restarting'
                ? { kind: 'failed', mode, reason: 'history_unavailable' }
                : now
            )
            return null
          }
          undo = commit()
          return restartPaneAgent({
            paneKey,
            mode,
            agent,
            sessionId: target,
            transcriptPath: retried && retried !== sessionId ? null : transcriptPath,
            ...(launchConfig && target === sessionId ? { launchConfig } : {})
          })
        })
        .then((result) => {
          // Only the newest request may report back.
          // A refused restart takes back what it queued; the prompt would reach whichever agent comes next.
          if (result && !result.ok) {
            undo?.()
          }
          if (result && !result.ok && current()) {
            setPhase({
              kind: 'failed',
              mode,
              reason: result.reason,
              ...(mode === 'resume' && target ? { sessionId: target } : {})
            })
          }
        })
        // A lost reply may still have restarted the agent: the prompt stays and the settle wait decides.
        .catch(() => {})
    },
    [paneKey, agent, sessionId, transcriptPath, launchConfig, phase]
  )
  useEffect(() => {
    if (phase.kind !== 'restarting') {
      return
    }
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
    return () => clearTimeout(settle)
  }, [phase])
  return useMemo(() => ({ phase, canResume, restart }), [phase, canResume, restart])
}
