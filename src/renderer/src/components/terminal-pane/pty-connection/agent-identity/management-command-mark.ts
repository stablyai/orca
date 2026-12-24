import { useAppStore } from '@/store/index'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { agentOfManagementCommand } from '../../../../../../shared/agent-status/title/agent-management-command'
import type { TerminalAgent } from '../../../../../../shared/agent-status/identity/terminal-agent'

export type ManagementCommandMark = {
  /** A line was submitted; `atShell` when it cannot be text typed into a running agent. */
  noteTypedCommand: (commandLine: string, atShell: boolean) => void
  /** More input was submitted while a typed command waits for its start mark. */
  noteFurtherInput: () => void
  noteCommandStarted: () => void
  noteCommandFinished: () => void
  /** Writes the pane's foreground entry, marked while a typed management command runs. */
  publish: (entry: PaneForegroundAgentEntry) => void
}

/** The host names the foreground program without its arguments, so only the typed line tells
 *  `openclaw logs` from `openclaw`. Every doubt leaves the entry unmarked: the logo then stays. */
export function createManagementCommandMark(
  paneKey: string,
  getBindingKey: () => string | null
): ManagementCommandMark {
  let typed: { agent: TerminalAgent; bindingKey: string | null } | null = null
  // A shell reports one start for a whole paste or loop, so a second line makes that start ambiguous.
  // A line that never starts (a syntax error) costs the next command its mark, then the start resets this.
  let lineWaits = false
  let running: { agent: TerminalAgent; bindingKey: string | null } | null = null
  const published = (): PaneForegroundAgentEntry | undefined =>
    useAppStore.getState().paneForegroundAgentByPaneKey[paneKey]

  const publish = (entry: PaneForegroundAgentEntry): void => {
    const marked =
      running !== null && running.agent === entry.agent && running.bindingKey === getBindingKey()
    useAppStore
      .getState()
      .setPaneForegroundAgent(paneKey, marked ? { ...entry, managementCommand: true } : entry)
  }

  return {
    noteTypedCommand: (commandLine, atShell) => {
      // A finished command's read stays published for seconds; its mark proves a shell too.
      const agent =
        !lineWaits && (atShell || published()?.managementCommand)
          ? agentOfManagementCommand(commandLine)
          : null
      typed = agent ? { agent, bindingKey: getBindingKey() } : null
      lineWaits ||= commandLine !== ''
    },
    noteFurtherInput: () => {
      typed = null
    },
    // Why not at Enter: a shell without OSC 133 never says when the command ends and a session starts.
    noteCommandStarted: () => {
      running = typed
      typed = null
      lineWaits = false
      const entry = published()
      if (!running && entry?.managementCommand) {
        // The read that settles the new command can be late, and it may be a session.
        const { managementCommand: _ended, ...unmarked } = entry
        publish(unmarked)
      }
    },
    noteCommandFinished: () => {
      typed = null
      lineWaits = false
      running = null
    },
    publish
  }
}
