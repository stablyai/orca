import {
  CLAUDE_IDLE,
  containsAgentSpinnerGlyph
} from '../../../../agent-status/title/agent-title-glyphs'
import { escapeInputEvent } from '../../../../terminal/input/agent-interrupt-key'
import { isAskUserQuestionTool } from '../../../../agent-status/lifecycle/agent-question-answered-intent'
import type { AgentHookEventPayload } from '../../../listener-event'
import type { AgentStatus } from '../../../../agent-status/title/agent-title-core'

export type ClaudeTerminalEvidence =
  | { kind: 'input'; data: string; fromUser?: true }
  | { kind: 'title'; title: string; staleWorkingTitleClear?: boolean }
  /** Claude's OSC 7501 activity; null once it stops reporting. Its titles then carry no glyph. */
  | { kind: 'activity'; status: AgentStatus | null }
  | { kind: 'reset' }

const TITLE_CONFIRMATION_WINDOW_MS = 5_000
// Why shorter: Claude reports idle as Escape lands; a later idle is likelier the turn finishing.
const ACTIVITY_CONFIRMATION_WINDOW_MS = 1_500

type Observation<Row> = {
  working: boolean
  workingRow?: Row
  pending?: { row: Row; at: number }
  /** While Claude reports OSC 7501 activity, that activity, not the title glyph, says working/idle. */
  programReports?: boolean
  /** Claude's OSC 7501 activity says a dialog blocks it. */
  blocked?: boolean
  /** When the last dialog closed into work; unset while one is open or after Claude rests. */
  dialogClosedAt?: number
  /** The lead call whose permission dialog blocks Claude. */
  permissionCall?: string
  /** The lead already waited on no single lead call while blocked, so a later sole call is another dialog's. */
  permissionAmbiguous?: boolean
  /** Lead permission call whose dialog closed into work; the next idle may be Esc/No. */
  closedPermissionCall?: string
}

/** Settles a lead PermissionRequest whose dialog Claude closed into work (approved) or idle (possibly dismissed). */
type ClaudeTerminalPermissionApproval<Row> = {
  /** The lead-owned call that is the only thing awaiting the user, if any. */
  awaitedCall: (row: Row) => string | undefined
  approved: (row: Row) => void
  /** Idle followed a dialog close for this lead call; inspect Claude's transcript before cancelling. */
  dismissed: (row: Row, toolUseId: string) => void
  /** Newer live activity or reset superseded any in-flight dismissal check for this pane. */
  cancelDismissal: (paneKey: string) => void
}

/** A sibling subagent hook restates the lead's wait under its own hook name, so this reads mainAgent. */
function isLeadWaiting(row: AgentHookEventPayload): boolean {
  return (
    row.payload.state === 'waiting' &&
    row.payload.mainAgent?.state === 'waiting' &&
    !isAskUserQuestionTool(row.payload.toolName)
  )
}

/** Correlates accepted Escape, and permission dialogs closing into work, with Claude's live activity
 *  (OSC 7501, else title), on the execution host. */
export class ClaudeTerminalInterruptTracker<Row extends AgentHookEventPayload> {
  private readonly observations = new Map<string, Observation<Row>>()

  constructor(
    private readonly readRow: (paneKey: string) => Row | undefined,
    private readonly interrupt: (row: Row) => void,
    private readonly permission?: ClaudeTerminalPermissionApproval<Row>
  ) {}

  observe(paneKey: string, evidence: ClaudeTerminalEvidence, now = Date.now()): void {
    if (evidence.kind === 'reset') {
      this.observations.delete(paneKey)
      this.permission?.cancelDismissal(paneKey)
      return
    }
    const row = this.readRow(paneKey)
    if (
      !row ||
      row.payload.agentType !== 'claude' ||
      row.providerSessionOnly ||
      row.restoredUnconfirmed ||
      row.isReplay ||
      row.structuredHost
    ) {
      this.observations.delete(paneKey)
      this.permission?.cancelDismissal(paneKey)
      return
    }
    if (evidence.kind === 'title' && evidence.staleWorkingTitleClear) {
      return
    }
    const observed = this.observations.get(paneKey) ?? { working: false }
    this.observations.set(paneKey, observed)
    if (evidence.kind === 'input') {
      const escape = escapeInputEvent(evidence.data)
      if (escape === 'release' || escape === 'repeat') {
        return
      }
      observed.pending =
        escape === 'press' &&
        observed.working &&
        // Activity is reported only on change, so while it says working the current row is that turn's.
        (observed.programReports === true ||
          observed.workingRow === row ||
          (row.payload.mainAgent?.stateStartedAt !== undefined &&
            observed.workingRow?.payload.mainAgent?.stateStartedAt ===
              row.payload.mainAgent.stateStartedAt &&
            observed.workingRow.providerSession?.id === row.providerSession?.id)) &&
        row.payload.state === 'working' &&
        (row.payload.mainAgent
          ? row.payload.mainAgent.state === 'working'
          : !row.claudeRunningNonAgentTask &&
            !row.payload.subagents?.some((child) => child.state !== 'idle'))
          ? { row, at: now }
          : undefined
      return
    }
    if (evidence.kind === 'activity') {
      observed.programReports = evidence.status !== null
      if (evidence.status !== 'idle') {
        this.permission?.cancelDismissal(paneKey)
      }
      const dismissedCall = this.settlePermission(observed, row, evidence.status, now)
      if (evidence.status !== null) {
        this.settle(
          observed,
          row,
          { working: evidence.status === 'working', idle: evidence.status === 'idle' },
          ACTIVITY_CONFIRMATION_WINDOW_MS,
          now
        )
      }
      if (dismissedCall !== undefined) {
        const afterSettle = this.readRow(paneKey)
        if (afterSettle && afterSettle.payload.state !== 'done') {
          this.permission?.dismissed(afterSettle, dismissedCall)
        }
      }
      return
    }
    if (!observed.programReports) {
      this.settle(
        observed,
        row,
        {
          working: containsAgentSpinnerGlyph(evidence.title),
          idle: evidence.title.trimStart().startsWith(CLAUDE_IDLE)
        },
        TITLE_CONFIRMATION_WINDOW_MS,
        now
      )
    }
  }

  /** One request is the pane's wait again, so an earlier ambiguous or settled binding no longer applies. */
  rebindPermission(paneKey: string): void {
    const observed = this.observations.get(paneKey)
    const row = this.readRow(paneKey)
    if (!observed?.blocked || !row) {
      return
    }
    observed.permissionCall = undefined
    observed.permissionAmbiguous = undefined
    this.bindPermissionCall(observed, row)
  }

  /** Claude closed every dialog it showed since `at` and went back to work. */
  closedDialogSince(paneKey: string, at: number): boolean {
    const closedAt = this.observations.get(paneKey)?.dialogClosedAt
    return closedAt !== undefined && closedAt >= at
  }

  /** Settles an approved dialog; on idle, returns the closed lead call whose transcript may show Esc/No. */
  private settlePermission(
    observed: Observation<Row>,
    row: Row,
    status: AgentStatus | null,
    now: number
  ): string | undefined {
    if (!this.permission) {
      return undefined
    }
    const wasBlocked = observed.blocked === true
    observed.blocked = status === 'permission'
    if (observed.blocked) {
      observed.dialogClosedAt = undefined
      observed.closedPermissionCall = undefined
      this.bindPermissionCall(observed, row)
      return undefined
    }
    // A dialog that opened before its hook landed binds the call as it closes.
    if (wasBlocked) {
      this.bindPermissionCall(observed, row)
    }
    const { permissionCall, permissionAmbiguous } = observed
    const bindingHolds = this.leadPermissionCall(row) === permissionCall
    if (status !== 'working') {
      observed.dialogClosedAt = undefined
    } else if (wasBlocked) {
      // With several requests waiting, the closed dialog does not say which one it answered.
      observed.dialogClosedAt = !permissionAmbiguous && bindingHolds ? now : undefined
    }
    observed.permissionCall = undefined
    observed.permissionAmbiguous = undefined
    if (status === 'working') {
      if (permissionCall !== undefined && bindingHolds) {
        this.permission.approved(row)
        // Esc/No also reports working before idle, so the next idle checks this call's transcript record.
        observed.closedPermissionCall = permissionCall
      }
      return undefined
    }
    if (status === 'idle') {
      const closedCall = observed.closedPermissionCall
      observed.closedPermissionCall = undefined
      return permissionCall !== undefined && bindingHolds ? permissionCall : closedCall
    }
    observed.closedPermissionCall = undefined
    return undefined
  }

  private bindPermissionCall(observed: Observation<Row>, row: Row): void {
    if (observed.permissionCall || observed.permissionAmbiguous) {
      return
    }
    observed.permissionCall = this.leadPermissionCall(row)
    // A hook already landed (the lead waits) but no single lead call awaits: never late-bind.
    observed.permissionAmbiguous = !observed.permissionCall && isLeadWaiting(row)
  }

  private leadPermissionCall(row: Row): string | undefined {
    return isLeadWaiting(row) ? this.permission?.awaitedCall(row) : undefined
  }

  private settle(
    observed: Observation<Row>,
    row: Row,
    { working, idle }: { working: boolean; idle: boolean },
    confirmationWindowMs: number,
    now: number
  ): void {
    observed.working = working
    observed.workingRow = working ? row : undefined
    const pending = observed.pending
    if (!pending) {
      return
    }
    // Continued busy output means Escape left the turn running, as when dismissing /usage.
    if (observed.working || pending.row !== row || now - pending.at > confirmationWindowMs) {
      observed.pending = undefined
      return
    }
    if (idle) {
      observed.pending = undefined
      this.interrupt(row)
    }
  }

  clear(): void {
    this.observations.clear()
  }
}
