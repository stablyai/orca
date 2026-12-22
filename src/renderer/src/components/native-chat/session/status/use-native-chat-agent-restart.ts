import { useCallback, useEffect, useMemo, useState } from 'react'
import { canResumePaneAgent, restartPaneAgent } from '@/lib/agent-session/resume/pane-agent-restart'
import type {
  PaneAgentRestartMode,
  PaneAgentRestartRefusal
} from '../../../../../../shared/native-chat/agent-presence/pane-agent-restart-contract'
import type { SleepingAgentLaunchConfig } from '../../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  holdNativeChatHistoryPrompt,
  releaseNativeChatHistoryPrompt,
  withdrawNativeChatHistoryPrompt
} from './native-chat-held-sends'
import { stopNativeChatHostRestarts } from './native-chat-host-restarts-stop'

// Why: past this the agent never reported back; the notice keeps its buttons for another try.
const AGENT_RESTART_SETTLE_MS = 60_000
/** Each pane's newest restart attempt, outliving the chat's remounts: only it may launch or report back. */
const newestAttemptByPane = new Map<string, number>()
let lastAttempt = 0

function startRestartAttempt(paneKey: string): () => boolean {
  const attempt = ++lastAttempt
  newestAttemptByPane.set(paneKey, attempt)
  return () => newestAttemptByPane.get(paneKey) === attempt
}

export type NativeChatAgentRestartPhase =
  | { kind: 'idle' }
  /** `sessionId` is set for a named resume: done once the chat shows that session. */
  | ({ kind: 'restarting'; mode: PaneAgentRestartMode } & Partial<NativeChatAgentRestartTarget>)
  /** A named resume keeps the conversation it targeted, so a retry asks for it again. */
  | ({
      kind: 'failed'
      mode: PaneAgentRestartMode
      reason: PaneAgentRestartRefusal
    } & Partial<NativeChatAgentRestartTarget>)

/** The conversation a named resume asked for, with the transcript some agents need to find it. */
type NativeChatAgentRestartTarget = { sessionId: string; transcriptPath: string | null }

export type NativeChatAgentRestart = {
  phase: NativeChatAgentRestartPhase
  canResume: boolean
  restart: (mode: PaneAgentRestartMode, history?: NativeChatAgentRestartHistory) => void
}

/** Restart with history: the prompt is read first, held only for a restart that still runs, and without it nothing
 *  restarts (starting without the history is the separate Start fresh). A refusal or any later choice withdraws the
 *  held prompt if still unsent. */
export type NativeChatAgentRestartHistory = {
  read: () => Promise<string | null>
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
    (mode: PaneAgentRestartMode, history?: NativeChatAgentRestartHistory) => {
      // Why: the exit of the agent a resume replaced can move `sessionId` to that stopped one.
      const retried =
        phase.kind === 'failed' && mode === 'resume' && phase.sessionId
          ? { sessionId: phase.sessionId, transcriptPath: phase.transcriptPath ?? null }
          : null
      const target: Partial<NativeChatAgentRestartTarget> =
        retried ?? (mode === 'resume' && sessionId ? { sessionId, transcriptPath } : {})
      const isCurrent = startRestartAttempt(paneKey)
      withdrawNativeChatHistoryPrompt(paneKey)
      // A named resume waits for its own session, exited or not; a fresh start takes any new one.
      setPhase({ kind: 'restarting', mode, ...target })
      // The host's automatic resume stops first, including one already preparing its own restart.
      const run = (): ReturnType<typeof restartPaneAgent> =>
        stopNativeChatHostRestarts(paneKey).then(() =>
          !isCurrent()
            ? { ok: true as const }
            : restartPaneAgent({
                paneKey,
                mode,
                agent,
                sessionId: target.sessionId ?? sessionId,
                transcriptPath: target.sessionId ? (target.transcriptPath ?? null) : transcriptPath,
                ...(launchConfig && (target.sessionId ?? sessionId) === sessionId
                  ? { launchConfig }
                  : {})
              })
        )
      if (history) {
        // Holds waiting messages from an agent that starts during the read; the read's prompt replaces it.
        holdNativeChatHistoryPrompt(paneKey, '')
      }
      void (
        history
          ? history.read().then((prompt) => {
              if (!isCurrent()) {
                return { ok: true as const }
              }
              if (!prompt) {
                return { ok: false as const, reason: 'no_history' as const }
              }
              // Held first so waiting messages stay behind it; released only once the replacement runs, so no other
              // agent in the pane meanwhile receives it.
              holdNativeChatHistoryPrompt(paneKey, prompt)
              return run().then((result) => {
                if (result.ok && isCurrent()) {
                  releaseNativeChatHistoryPrompt(paneKey)
                }
                return result
              })
            })
          : run()
      )
        // A thrown attempt must not leave its prompt holding the queue.
        .catch(() => ({ ok: false as const, reason: 'failed' as const }))
        .then((result) => {
          // Only the newest request may report back.
          if (!result.ok && isCurrent()) {
            withdrawNativeChatHistoryPrompt(paneKey)
            setPhase({ kind: 'failed', mode, reason: result.reason, ...target })
          }
        })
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
          sessionId: phase.sessionId,
          transcriptPath: phase.transcriptPath
        }),
      AGENT_RESTART_SETTLE_MS
    )
    return () => clearTimeout(settle)
  }, [phase])
  return useMemo(() => ({ phase, canResume, restart }), [phase, canResume, restart])
}
