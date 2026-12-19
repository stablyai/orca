import {
  claudeUserStoppedTurn,
  readClaudeToolRecord
} from '../../runtime/orchestration/workers/approvals/claude-tool-result-close'
import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { clearClaudeToolCard } from '../../../shared/agent-hook-listener/providers/claude/lifecycle/claude-roster-state'
import { PaneTimers } from './program-status/pane-timers'
import { isServerRow, type EnrichedAgentHookEventPayload } from './server-types'

// Claude's transcript flush can trail OSC 7501 idle by milliseconds; retry briefly, then stop.
const DISMISSAL_RETRY_DELAYS_MS = [50, 100, 150, 250, 400]

export type ClaudePermissionDismissalHost = {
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
  private readonly claims = new Map<string, number>()
  private nextClaimId = 0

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
    const claimId = ++this.nextClaimId
    this.claims.set(row.paneKey, claimId)
    void this.probe(row.paneKey, claimId, toolUseId, transcriptPath, 0)
  }

  cancel(paneKey: string): void {
    this.claims.delete(paneKey)
    this.timers.cancel(paneKey)
  }

  clearAll(): void {
    this.claims.clear()
    this.timers.clear()
  }

  private clearClaim(paneKey: string, claimId: number): void {
    if (this.claims.get(paneKey) === claimId) {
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
      row.payload.agentType !== 'claude' ||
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
    paneKey: string,
    claimId: number,
    toolUseId: string,
    transcriptPath: string,
    attempt: number
  ): Promise<void> {
    const record = await readClaudeToolRecord(transcriptPath, toolUseId).catch(() => null)
    const current =
      this.claims.get(paneKey) === claimId
        ? this.eligibleRow(paneKey, toolUseId, transcriptPath)
        : null
    if (!current) {
      this.clearClaim(paneKey, claimId)
      return
    }
    if (record?.result) {
      this.clearClaim(paneKey, claimId)
      if (claudeUserStoppedTurn(record.result)) {
        this.host.onUserStopped(current, toolUseId)
      }
      return
    }
    const delayMs = DISMISSAL_RETRY_DELAYS_MS[attempt]
    if (delayMs === undefined) {
      this.clearClaim(paneKey, claimId)
      return
    }
    // cancel()/clearClaim() drop this timer, and probe re-checks eligibility after its read.
    this.timers.defer(paneKey, delayMs, () => {
      void this.probe(paneKey, claimId, toolUseId, transcriptPath, attempt + 1)
    })
  }
}
