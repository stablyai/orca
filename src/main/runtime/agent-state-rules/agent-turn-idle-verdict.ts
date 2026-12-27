// A shell prompt can look complete even after command-not-found; require fresh agent completion.
// Status-free panes may finish after startup grace if the shell did not refuse the command.
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import {
  isLeadDoneUnderMonitoring,
  mainAgentTurnInterrupted
} from '../../../shared/agent-status/lifecycle/agent-lead-status-fold'
import { STAGED_STARTUP_COMMAND_PREFIX } from '../../../shared/shell/launch/startup-command-staging'

/** Covers agent spin-up over SSH before an idle pane without agent status is believed. */
export const AGENT_START_GRACE_MS = 2 * 60 * 1000
/** Only output after the prompt: a refusal further up predates this turn. */
const MISSING_COMMAND_TAIL_LINES = 6

// bash, zsh, dash/sh, English fish, PowerShell and cmd.exe refusing a command that does not exist. Substring-matched
// so a user's agent command override (`claude-work`, a quoted path), which the names omit, still counts.
const MISSING_COMMAND_PATTERNS = [
  /command not found/i,
  /^\S+: \d+: \S+: not found$/i,
  /unknown command/i,
  /is not recognized as (?:the name of a cmdlet|an internal or external command)/i
]
// Windows shell refusals that quote the refused command, so it must be the agent's exactly. Windows
// PowerShell 5.1's message row sits above the tail window, so match the start of its CategoryInfo row, which a narrow
// pane does not wrap away.
const NAMED_MISSING_COMMAND_PATTERNS = [
  /'([^']+)' is not recognized as a name of a cmdlet/i,
  // The empty activity list is command resolution's; a cmdlet's own ObjectNotFound row names the cmdlet there.
  /^\+ CategoryInfo +: [^(]*\(([^()]+?) ?:String\) \[\], /,
  /^'([^']+)' \u4e0d\u662f[\u5185\u5167]\u90e8\u6216\u5916\u90e8\u547d\u4ee4/
]
// Interactive bash, sh, ksh and mksh in any locale: `<shell>: <command>: <reason>` (bash 5.2 fr puts NBSP before the
// colon, zh_TW a fullwidth colon). Reason-agnostic, so it counts only when at most a two-line prompt follows it;
// more below it is likely a running agent quoting it.
const POSIX_SHELL_REFUSAL = /^-?(?:ba|k|mk)?sh: ([^\s:\uff1a]+)\s?[:\uff1a]/
const POSIX_SHELL_REFUSAL_TAIL_LINES = 3
// fish 4.1+ in zh_CN, zh_TW and ja: `fish: <reason>: <command>`, maybe no space after a fullwidth colon. When the
// command is not first in its source (env prefix, staged script), a bare `fish:` row, that source and a caret follow;
// then the refusal counts if at most a two-line prompt follows the caret.
const FISH_REFUSAL = /^fish[:\uff1a][^:\uff1a]+[:\uff1a]\s?([^\s:\uff1a]+)$/
const FISH_BACKTRACE_HEAD = /^fish[:\uff1a]$/
const FISH_BACKTRACE_CARET = /^\^(?:~*\^)?$/

// An rc file's startup `read` can eat the `.` of `. '<staged script>'`, so the shell runs the 0600 script and refuses it.
// bash/sh print `<script>: Permission denied`, zsh `permission denied: <script>`; errors from inside the script do not.
const STAGED_SCRIPT = `${STAGED_STARTUP_COMMAND_PREFIX}[0-9a-f]+\\.sh`
const REFUSAL = '(?:permission denied|no such file or directory)'
const STAGED_SCRIPT_REFUSAL = new RegExp(
  `${STAGED_SCRIPT}: ${REFUSAL}$|${REFUSAL}: [^:]*${STAGED_SCRIPT}$`,
  'i'
)

export type AgentTurnStatusRow = Pick<
  AgentStatusIpcPayload,
  'state' | 'stateStartedAt' | 'sessionBoundary' | 'providerSessionOnly' | 'interrupted'
> &
  Partial<Pick<AgentStatusIpcPayload, 'workingMode' | 'mainAgent' | 'claudeTaskWakeupPending'>>

export type IdleAgentTurnEvidence = {
  rows: readonly AgentTurnStatusRow[]
  /** Ignore status from turns before this prompt. */
  sentAt: number
  /** When the agent started if later than `sentAt`, as after an account switch; startup grace runs from it. */
  agentStartedAt?: number
  tail: readonly string[]
  /** Read only when no fresh `done` decides it: the names the agent command may run under. */
  readAgentCommands: () => readonly string[]
}

export type IdleAgentTurnVerdict =
  /** `interrupted`: the agent reported this turn cut off before it finished. */
  | { kind: 'completed'; interrupted: boolean }
  | { kind: 'failed'; missingCommandLine: string }
  /** An idle shell that may not have started the agent yet. */
  | { kind: 'wait' }

/** Match shell refusals of the agent command or its staged launch script, excluding commands run by its tools. */
export function findMissingCommandLine(
  tail: readonly string[],
  commands: readonly string[]
): string | null {
  const names = commands.map((command) => command.split(/\s+/)[0]).filter(Boolean)
  const recent = tail
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-MISSING_COMMAND_TAIL_LINES)
  return (
    recent.find(
      (line, index) =>
        (MISSING_COMMAND_PATTERNS.some((pattern) => pattern.test(line)) &&
          names.some((name) => line.includes(name))) ||
        NAMED_MISSING_COMMAND_PATTERNS.some((pattern) =>
          names.includes(pattern.exec(line)?.[1] ?? '')
        ) ||
        (index >= recent.length - POSIX_SHELL_REFUSAL_TAIL_LINES &&
          names.includes(POSIX_SHELL_REFUSAL.exec(line)?.[1] ?? '')) ||
        ((index >= recent.length - POSIX_SHELL_REFUSAL_TAIL_LINES ||
          (FISH_BACKTRACE_HEAD.test(recent[index + 1] ?? '') &&
            recent
              .slice(-POSIX_SHELL_REFUSAL_TAIL_LINES)
              .some((row) => FISH_BACKTRACE_CARET.test(row)))) &&
          names.includes(FISH_REFUSAL.exec(line)?.[1] ?? '')) ||
        STAGED_SCRIPT_REFUSAL.test(line)
    ) ?? null
  )
}

/** The row reports a finished turn: done, or held only by background shells with no wake-up owed. */
export function isTurnFinishedRow(row: AgentTurnStatusRow): boolean {
  return row.state === 'done' || isLeadDoneUnderMonitoring(row)
}

/** When the agent reported its turn ended; a connect-time `done` reports no turn. */
export function turnDoneAt(row: AgentTurnStatusRow): number | undefined {
  if (row.providerSessionOnly || row.sessionBoundary || !isTurnFinishedRow(row)) {
    return undefined
  }
  // Prefer mainAgent.stateStartedAt on done rows too so a background shell exiting later cannot
  // advance row.stateStartedAt past a new run's sentAt and falsely complete it.
  return row.mainAgent?.state === 'done' ? row.mainAgent.stateStartedAt : row.stateStartedAt
}

/** A held row keeps the lead's cancellation only on its outcome; `interrupted` rides done rows alone. */
export function turnInterrupted(row: AgentTurnStatusRow): boolean {
  return row.interrupted === true || mainAgentTurnInterrupted(row.mainAgent)
}

/** The agent's own report that the turn sent at `sentAt` ended. */
export function isTurnDoneSince(row: AgentTurnStatusRow, sentAt: number): boolean {
  const doneAt = turnDoneAt(row)
  return doneAt !== undefined && doneAt >= sentAt
}

export function judgeIdleAgentTurn(
  evidence: IdleAgentTurnEvidence,
  now: number
): IdleAgentTurnVerdict {
  const { sentAt } = evidence
  // Resume identity is no status report.
  const rows = evidence.rows.filter((row) => !row.providerSessionOnly)
  const done = rows.filter((row) => isTurnDoneSince(row, sentAt))
  if (done.length > 0) {
    return { kind: 'completed', interrupted: done.some(turnInterrupted) }
  }
  const missing = findMissingCommandLine(evidence.tail, evidence.readAgentCommands())
  if (missing) {
    return { kind: 'failed', missingCommandLine: missing }
  }
  // Only an agent that never reports status is believed done by an idle pane.
  return rows.length === 0 &&
    now - Math.max(sentAt, evidence.agentStartedAt ?? sentAt) >= AGENT_START_GRACE_MS
    ? { kind: 'completed', interrupted: false }
    : { kind: 'wait' }
}
