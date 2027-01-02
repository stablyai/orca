// The deps a restart resume runs on, and what it holds per worker.

import type { WorkerAccountGrantRefValue } from '#shared/orchestration/worker-accounts/worker-account-grant'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalPromptSubmitHold } from '#shared/terminal/runtime/runtime-terminal-send-contract'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { WorkerRestartResumeClaim } from '../../db/worker-dispatch/worker-restart-resume'
import type { WorkerResumeSession } from '../../db/dispatch-context/worker-follow-up-lineage'

/** The home's answer to a held restart, and how to release its hold once acted on. */
export type HomeAnswer = { verdict: 'go' | 'superseded'; settle: () => void }

export type TerminalWorkerRestartResumeDeps = {
  getDb: () => OrchestrationDb | null
  resumeWorkOnRestart: () => boolean
  /** Resumes the conversation in a new terminal of the workspace; null when it cannot. */
  reopen: (
    worktreeId: string,
    session: WorkerResumeSession,
    mutationId: string,
    dispatchId?: string,
    switchTo?: WorkerAccountGrantRefValue
  ) => Promise<{ handle: string } | null>
  /** Starts the pane again in its conversation, never as a shell or a fresh agent; false when it is gone. */
  startPane: (worktreeId: string, paneKey: string, session: WorkerResumeSession) => Promise<boolean>
  /** Ends the agent in this terminal and resolves once it is gone; false when it would not end. */
  stopAgent?: (handle: string) => Promise<boolean>
  terminalAuthority: (
    handle: string
  ) => { paneKey: string; processIncarnation: string; hostScope?: string } | null
  handleForPane: (paneKey: string) => string | null
  /** What this pane's live agent runs, as far as its hooks have said. */
  paneConversation: (paneKey: string, sessionId: string) => 'own' | 'other' | 'unknown'
  /** The conversations this pane's live agent reported. */
  paneSessions: (paneKey: string) => readonly string[]
  /** Resolves once the resumed agent's composer takes input; false when it never does. */
  waitForAgentReady: (handle: string, agent: TuiAgent) => Promise<boolean>
  /** False when the agent provably did not start the turn, 'unobserved' when nothing shows either
   *  way; the hold when Orca left it unsubmitted. */
  sendPrompt: (
    handle: string,
    prompt: string,
    operationId: string
  ) => Promise<boolean | 'unobserved' | { withheldFor: RuntimeTerminalPromptSubmitHold }>
  /** The continue prompt waits unsent behind a dialog or typing: its coordinator is told once. */
  reportContinueWithheld: (
    dispatchId: string,
    handle: string,
    hold: RuntimeTerminalPromptSubmitHold
  ) => Promise<void>
  /** A terminal this resume opened for a Dispatch that settled meanwhile; nobody owns its agent. */
  closeTerminal: (handle: string) => Promise<unknown>
  /** Decides again a rest the worker's report was held back for; no wait outlives its lost terminal. */
  decideHeldRest: (dispatchId: string) => void
  /** The resumed worker is up but could not be asked to continue: its coordinator hears it rests. */
  reportResting: (paneKey: string) => Promise<void>
  /** A resume now waits on a person: the restart offer is read again where it is shown. */
  offersChanged: () => void
  setTimer: (run: () => void, delayMs: number) => { cancel: () => void }
  /** For work another Orca placed here: waits for that Orca's go before resuming; null when this
   *  host's own work resumes at once. */
  homeAnswer?: (dispatchId: string) => Promise<HomeAnswer> | null
}

export type PaneRestartOwner = {
  exited: boolean
  agentExited?: boolean
  canBind: (process: string) => boolean | 'pending'
  ownsExit: () => boolean
  settled: (bound: boolean) => void
}

export type HeldWorker = {
  claim: WorkerRestartResumeClaim
  /** Today's outcome for this worker: its Dispatch fails and its coordinator hears it was lost. */
  fail: () => void
  /** The pane being started again in place, and the process it lost. */
  skipContinue?: boolean
  inPlace?: { paneKey: string; lostIncarnation: string | null; timer: { cancel: () => void } }
  /** Offered to a person: its pane's new process takes the Dispatch, but nothing asks it to go on. */
  offered?: true
  /** Replaced in place (account switch, MCP restart): does not enter startup-recovery's `resumed` set. */
  replaced?: true
  /** Held from main's restart stop: every process its restarts stopped, and whether the latest
   *  restart's start has yet to say which conversation it resumed. */
  restart?: { stopped: Set<string>; startPending: boolean; owner?: PaneRestartOwner }
  /** A person's Resume waiting on this worker: told whether its agent came back. */
  settled?: (resumed: boolean) => void
  /** That Resume's answer, which a repeat Resume shares. */
  answer?: Promise<boolean>
  /** Waiting on its home's answer before the pane that came back takes the Dispatch. */
  awaitingHome?: true
  /** An account switch: the grant it reopens on, and its own reopen key per switch. */
  switchTo?: WorkerAccountGrantRefValue
  mutationId?: string
}
