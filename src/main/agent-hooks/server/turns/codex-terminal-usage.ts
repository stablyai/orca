import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import type { CodexRolloutRateLimitsSnapshot } from '#shared/agent-hook-listener/providers/codex/codex-turn-transcript'

/** Limits Codex wrote into a terminal's session file, seen while reading it for status. */
export type CodexTerminalUsage = {
  paneKey: string
  sessionFile: string
  limits: CodexRolloutRateLimitsSnapshot
  readAt: number
}

/** Tells each new report once; it reads nothing itself. */
export class CodexTerminalUsageReports {
  private readonly told = new WeakMap<object, CodexRolloutRateLimitsSnapshot>()

  constructor(
    private readonly state: HookListenerState,
    private readonly tell: (usage: CodexTerminalUsage) => void
  ) {}

  publish(paneKey: string): void {
    const transcript = this.state.codexSubagentTranscriptByPaneKey.get(paneKey)
    const limits = transcript?.rateLimits
    if (
      !limits?.reportedAt ||
      !transcript?.parent.filePath ||
      this.told.get(transcript) === limits
    ) {
      return
    }
    this.told.set(transcript, limits)
    this.tell({
      paneKey,
      sessionFile: transcript.parent.filePath,
      limits,
      readAt: limits.reportedAt
    })
  }
}
