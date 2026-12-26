import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/rows/status-row-types'
import {
  terminalLaunchFacts,
  type TerminalLaunchResult
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

export type SavedTerminalLaunchResultsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getPtyForPane(paneKey: string): RuntimePtyWorktreeRecord | null
}

/** What a terminal launch decided about a saved conversation, kept while that same launch still runs. */
export class SavedTerminalLaunchResults {
  constructor(private readonly host: SavedTerminalLaunchResultsHost) {}

  remember(ptyId: string, result: TerminalLaunchResult): void {
    const pty = this.host.getPty(ptyId)
    if (pty && result.savedResumeDecision) {
      pty.savedTerminalLaunchResult = {
        incarnationId: pty.incarnationId,
        launchConfig: pty.launchConfig,
        launchToken: pty.launchToken,
        result: terminalLaunchFacts(result)
      }
    }
  }

  get(ptyId: string): TerminalLaunchResult | undefined {
    const pty = this.host.getPty(ptyId)
    const saved = pty?.savedTerminalLaunchResult
    if (!pty) {
      return undefined
    }
    return terminalLaunchFacts({
      ...(saved?.incarnationId === pty.incarnationId &&
      saved.launchConfig === pty.launchConfig &&
      saved.launchToken === pty.launchToken
        ? saved.result
        : {}),
      launchAgent: pty.launchAgent ?? undefined,
      launchToken: pty.launchToken ?? undefined,
      launchConfig: pty.launchConfig ?? undefined
    })
  }

  /** A local hook that names its agent process supersedes the launch result saved for this PTY. */
  clearOnAgentHook(event: EnrichedAgentHookEventPayload): void {
    const pty = this.host.getPtyForPane(event.paneKey)
    if (
      pty &&
      event.connectionId === null &&
      !event.structuredHost &&
      event.agentPresence?.process
    ) {
      delete pty.savedTerminalLaunchResult
    }
  }
}
