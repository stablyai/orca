import type { RuntimeTerminalSend } from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { AgentPromptActivity } from '../input/agent-prompt-submission-verification'
import type { PromptQueueBinding } from './prompt-queue-state'

export type PromptQueueTarget = { handle: string; ptyId: string }

/** What runs in the pane's terminal now. */
export type PromptQueueSessionRead =
  | { kind: 'agent'; binding: PromptQueueBinding }
  /** A recognized agent the queue does not drive. */
  | { kind: 'unsupported-agent' }
  /** The PTY is live but no agent is in front: a shell, another program, or one not recognized yet. */
  | { kind: 'no-agent'; shellInFront: boolean; agentEpoch: number }
  /** The terminal is unreachable for now (an SSH link down); its process may still run. */
  | { kind: 'disconnected' }
  /** The terminal's process is gone. */
  | { kind: 'exited' }

/** Why a prompt must not be typed in right now, besides plain readiness. */
export type PromptQueueBlocker =
  | { kind: 'busy' }
  | { kind: 'approval' }
  | { kind: 'menu' }
  | { kind: 'draft' }
  | { kind: 'not-ready' }
  | { kind: 'agent-unrecognized' }

/** The outcome of waiting for the agent's own idle evidence (`orca terminal wait --for tui-idle`). */
export type PromptQueueReadyWait = 'ready' | 'blocked' | 'timeout' | 'exited' | 'aborted'

export type PromptQueueScreenRead = {
  outputSequence: number
  lastOutputAt: number | null
  composerText: string | null
}

export type PromptQueueSendOptions = {
  requestId: string
  expectedBinding: { ptyId: string; processIncarnation: string }
  /** Runs right before the first byte is written; throwing refuses the send with nothing written. */
  beforeFirstWrite: () => void
  onSubmitWritten: () => void
  onInputAccepted: (send: RuntimeTerminalSend) => void
}

/** The runtime facts and actions the queue engine needs; the runtime layer adapts its own. */
export type PromptQueueHost = {
  /** The live terminal in this pane, or null when the pane holds none. */
  resolvePane(paneKey: string): PromptQueueTarget | null
  readSession(target: PromptQueueTarget): PromptQueueSessionRead
  readActivity(target: PromptQueueTarget): AgentPromptActivity
  /** Dialogs, drafts, typing, menus and a turn in progress; null when none holds the next prompt. */
  readBlocker(target: PromptQueueTarget): PromptQueueBlocker | null
  /** Settles on fresh idle evidence (strong, or weak confirmed on the rendered screen). */
  waitReady(
    target: PromptQueueTarget,
    signal: AbortSignal,
    timeoutMs: number
  ): Promise<PromptQueueReadyWait>
  readScreen(ptyId: string): PromptQueueScreenRead
  /** Whether a turn that finished at or after `sinceMs` ended by the person's interrupt; null when unknown. */
  readTurnInterrupted(target: PromptQueueTarget, sinceMs: number): boolean | null
  send(
    target: PromptQueueTarget,
    text: string,
    options: PromptQueueSendOptions
  ): Promise<RuntimeTerminalSend>
  now(): number
}
