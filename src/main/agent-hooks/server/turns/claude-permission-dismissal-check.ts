import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { statusHarnessOf } from '#shared/agent-status/contracts/agent-status-types'
import { clearClaudeToolCard } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import {
  claudeUserStoppedTurn,
  readClaudeToolRecord
} from '../../../runtime/orchestration/workers/approvals/claude-tool-result-close'
import { PaneTimers } from '../program-status/pane-timers'
import { type EnrichedAgentHookEventPayload, isServerRow } from '../rows/status-row-types'

// Claude's transcript flush can trail OSC 7501 idle by milliseconds; retry briefly, then stop.
const DISMISSAL_RETRY_DELAYS_MS = [50, 100, 150, 250, 400]

type ClaudePermissionDismissalHost = {
  isActive: (paneKey: string) => boolean
  soleLeadPermissionCallId: (paneKey: string) => string | undefined
  onUserStopped: (row: EnrichedAgentHookEventPayload, toolUseId: string) => void
}

/** Drop only the dismissed lead call; plugin calls and other user waits keep their own settlement. */
export function clearDismissedClaudePermissionState(
  state: HookListenerState,
  paneKey: string,
  toolUseId: string,
  wasWaiting: boolean
): void {
  if (wasWaiting) {
    clearClaudeToolCard(state, paneKey)
  }
  const open = state.claudeOpenToolUsesByPaneKey.get(paneKey)
  if (!open) {
    return
  }
  const remaining = open.filter((entry) => entry.kind !== 'tool' || entry.toolUseId !== toolUseId)
  if (remaining.length > 0) {
    state.claudeOpenToolUsesByPaneKey.set(paneKey, remaining)
  } else {
    state.claudeOpenToolUsesByPaneKey.delete(paneKey)
  }
}

/** Confirms a Claude permission dialog dismissal from Claude's own transcript tool_result, off the event loop. */
export class ClaudePermissionDismissalCheck {
  private readonly timers = new PaneTimers()
  private readonly claims = new Map<string, { paneKey: string }>()

  constructor(
    private readonly state: HookListenerState,
    private readonly host: ClaudePermissionDismissalHost
  ) {}

  schedule(row: EnrichedAgentHookEventPayload, toolUseId: string): void {
    const transcriptPath = row.providerSession?.transcriptPath
    if (!transcriptPath || !this.eligibleRow(row.paneKey, toolUseId, transcriptPath)) {
      return
    }
    this.cancel(row.paneKey)
    const claim = { paneKey: row.paneKey }
    this.claims.set(row.paneKey, claim)
    void this.probe(claim, toolUseId, transcriptPath, 0)
  }

  move(from: string, to: string): void {
    if (from === to) {
      return
    }
    this.cancel(to)
    const claim = this.claims.get(from)
    if (claim) {
      this.claims.delete(from)
      claim.paneKey = to
      this.claims.set(to, claim)
      this.timers.move(from, to)
    }
  }

  cancel(paneKey: string): void {
    this.claims.delete(paneKey)
    this.timers.cancel(paneKey)
  }

  clearAll(): void {
    this.claims.clear()
    this.timers.clear()
  }

  private clearClaim(paneKey: string, claim: { paneKey: string }): void {
    if (this.claims.get(paneKey) === claim) {
      this.claims.delete(paneKey)
      this.timers.cancel(paneKey)
    }
  }

  private isCallOpen(paneKey: string, toolUseId: string): boolean {
    return (this.state.claudeOpenToolUsesByPaneKey.get(paneKey) ?? []).some(
      (entry) => entry.kind === 'tool' && entry.toolUseId === toolUseId
    )
  }

  private eligibleRow(
    paneKey: string,
    toolUseId: string,
    transcriptPath: string
  ): EnrichedAgentHookEventPayload | null {
    if (!this.host.isActive(paneKey) || !this.isCallOpen(paneKey, toolUseId)) {
      return null
    }
    const row = this.state.lastStatusByPaneKey.get(paneKey)
    if (
      !row ||
      !isServerRow(row) ||
      row.connectionId ||
      row.providerSessionOnly ||
      row.restoredUnconfirmed ||
      row.structuredHost ||
      row.paneSleep ||
      statusHarnessOf(row.payload) !== 'claude' ||
      row.providerSession?.transcriptPath !== transcriptPath
    ) {
      return null
    }
    // soleLeadPermissionCallId requires a waiting lead to await this call alone.
    return this.state.claudeLeadStateByPaneKey.get(paneKey)?.state === 'working' ||
      this.host.soleLeadPermissionCallId(paneKey) === toolUseId
      ? row
      : null
  }

  private async probe(
    claim: { paneKey: string },
    toolUseId: string,
    transcriptPath: string,
    attempt: number
  ): Promise<void> {
    const record = await readClaudeToolRecord(transcriptPath, toolUseId).catch(() => null)
    const { paneKey } = claim
    const current =
      this.claims.get(paneKey) === claim
        ? this.eligibleRow(paneKey, toolUseId, transcriptPath)
        : null
    if (!current) {
      this.clearClaim(paneKey, claim)
      return
    }
    if (record?.result) {
      this.clearClaim(paneKey, claim)
      if (claudeUserStoppedTurn(record.result)) {
        this.host.onUserStopped(current, toolUseId)
      }
      return
    }
    const delayMs = DISMISSAL_RETRY_DELAYS_MS[attempt]
    if (delayMs === undefined) {
      this.clearClaim(paneKey, claim)
      return
    }
    // cancel()/clearClaim() drop this timer, and probe re-checks eligibility after its read.
    this.timers.defer(paneKey, delayMs, () => {
      void this.probe(claim, toolUseId, transcriptPath, attempt + 1)
    })
  }
}
