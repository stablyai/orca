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

// bash, zsh, dash/sh, fish, PowerShell and cmd.exe refusing a command that does not exist. Substring-matched so a
// user's agent command override (`claude-work`, a quoted path), which the names omit, still counts.
const MISSING_COMMAND_PATTERNS = [
  /command not found/i,
  /^\S+: \d+: \S+: not found$/i,
  /unknown command/i,
  /is not recognized as (?:the name of a cmdlet|an internal or external command)/i
]
// Windows refusals that quote the refused command, so it must be the agent's exactly. Windows PowerShell 5.1's message
// row sits above the tail window, so match the start of its CategoryInfo row, which a narrow pane does not wrap away.
const NAMED_MISSING_COMMAND_PATTERNS = [
  /'([^']+)' is not recognized as a name of a cmdlet/i,
  // The empty activity list is command resolution's; a cmdlet's own ObjectNotFound row names the cmdlet there.
  /^\+ CategoryInfo +: [^(]*\(([^()]+?) ?:String\) \[\], /,
  /^'([^']+)' \u4e0d\u662f[\u5185\u5167]\u90e8\u6216\u5916\u90e8\u547d\u4ee4/,
  // bash's own translations, which name the refused command just before the colon (bash 5.2 "%s: command not found",
  // 5.3 "command not found"; 5.2 fr puts a no-break space before the colon, zh_TW a fullwidth colon): de, fr, es, ja,
  // zh_CN, zh_TW, ru, ko (5.2, 5.3), pt/pt_BR, tr. Named, unlike English: an rc-file path in the line can hold the agent's
  // name while the refusal is another command's. Escaped so the orcad bundle stays ASCII. Starts only at a token's
  // start, so a long colonless token is scanned once, not again from each of its characters.
  /(?<![^\s:\uff1a])([^\s:\uff1a]+)[ \u00a0]?[:\uff1a] ?(?:Kommando nicht gefunden|commande introuvable|orden no encontrada|\u30b3\u30de\u30f3\u30c9\u304c\u898b\u3064\u304b\u308a\u307e\u305b\u3093|\u672a\u627e\u5230\u547d\u4ee4|\u6307\u4ee4\u627e\u4e0d\u5230|\u043a\u043e\u043c\u0430\u043d\u0434\u0430 \u043d\u0435 \u043d\u0430\u0439\u0434\u0435\u043d\u0430|\uba85\ub839(?:\uc5b4\ub97c|\uc744) \ucc3e\uc744 \uc218 \uc5c6\uc74c|comando n\u00e3o encontrado|komut yok)/i
]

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
      (line) =>
        (MISSING_COMMAND_PATTERNS.some((pattern) => pattern.test(line)) &&
          names.some((name) => line.includes(name))) ||
        NAMED_MISSING_COMMAND_PATTERNS.some((pattern) =>
          names.includes(pattern.exec(line)?.[1] ?? '')
        ) ||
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
  return rows.length === 0 && now - sentAt >= AGENT_START_GRACE_MS
    ? { kind: 'completed', interrupted: false }
    : { kind: 'wait' }
}
