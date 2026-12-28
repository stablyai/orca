import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { Late } from '../../parts/late'
import type { TerminalInput } from '../../terminal/input/terminal-input-contract'
import type { PtyHost } from '../../terminal/lifecycle/pty-host-contract'
import type { PtyRegistry } from '../../terminal/lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../catalog/workspace-lookups-contract'

/** The list of every workspace with what runs in it. No other part calls it. */
export type WorkspaceOverview = object

export type WorkspaceOverviewDeps = {
  input: TerminalInput
  window: RuntimeWindow
  host: RuntimeHost
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  ptyHost: PtyHost
  agents: PaneAgents
  bots: RuntimeBots
  mail: AgentMail
  orchestration?: Pick<RuntimeOrchestration, 'getExistingOrchestrationDb'> &
    Partial<Pick<RuntimeOrchestration, 'getExistingOrchestrationDbAsync'>>

  registry: Late<PtyRegistry, 'refreshPtyWorktreeRecordsFromController'>
}
