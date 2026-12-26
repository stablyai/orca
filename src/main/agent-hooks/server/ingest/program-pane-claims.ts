import type { AgentStatusObservationSequencer } from '#shared/agent-status/contracts/agent-status-observation'
import type { AgentExits } from '../exits/agent-exits'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { PaneRetirementFences } from '../panes/pane-retirement-fences'
import type { HookStatusRows } from '../rows/hook-status-rows'

/** What a running program's OSC 7501 report may claim in a pane whose last agent ended or was retired. */
export class ProgramPaneClaims {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      paneFences: Pick<PaneRetirementFences, 'isPaneClosed' | 'isShut'>
      agents: Pick<PaneAgents, 'identityOf'>
      exits: Pick<AgentExits, 'get' | 'forget'>
      observations: Pick<AgentStatusObservationSequencer, 'rebind'>
    }
  ) {}

  /** A retired pane whose tab is open still hears the program running in it: its live report,
   *  then any report while that program's row stands. In-band reports arrive in byte order, so
   *  the fence that keeps the ended run's hooks out stays up. */
  admitToRetiredPane(paneKey: string, liveReport: boolean): boolean {
    const ownerPaneKey = this.parts.aliases.resolve(paneKey)
    if (
      !this.parts.paneFences.isPaneClosed(ownerPaneKey) ||
      this.parts.paneFences.isShut(ownerPaneKey)
    ) {
      return false
    }
    const row = this.parts.rows.get(ownerPaneKey)
    if (row && !row.providerSessionOnly && row.observation?.origin === 'osc') {
      return true
    }
    if (liveReport) {
      this.parts.observations.rebind(ownerPaneKey)
    }
    return liveReport
  }

  /** Whether a running program's report replaces the pane's row rather than updating it, which
   *  would keep an ended agent's presence, session, cancelled turn and children. It replaces the
   *  row of an agent that ended, and the hidden row a retired pane kept for resume: whether that
   *  agent still runs is unproven, and an unknown conversation is safer than the wrong one. */
  takesOverEndedRow(paneKey: string, retired: boolean): boolean {
    const row = this.parts.rows.get(paneKey)
    const keptForResume = row?.providerSessionOnly === true
    // A launch seed names the conversation of the run now reporting, even one seeded in the
    // millisecond its predecessor's exit was recorded.
    const seeded =
      keptForResume && row.observation?.origin === 'launch' && !row.agentPresence?.ended
    // Why the cheap reads first: this runs on every live report, and few panes hold an exit.
    const exit = this.parts.exits.get(paneKey)
    const ended =
      row !== undefined &&
      !seeded &&
      (row.agentPresence?.ended || exit !== undefined) &&
      this.parts.agents.identityOf(paneKey, null)?.ended === true
    // An exit recorded this millisecond would read the successor's row as ended too.
    if (exit && exit.at >= Date.now()) {
      this.parts.exits.forget(paneKey)
    }
    return ended || (retired && keptForResume && !seeded)
  }
}
