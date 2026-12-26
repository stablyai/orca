import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import type { TerminalTitleFactMeta } from '#shared/terminal/output/terminal-output-side-effects'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { PaneRestarts } from '../../session-lifecycle/pane-restarts-contract'
import type { Late } from '../../parts/late'
import type { SessionTabLists } from '../../session-tabs/publication/session-tab-lists-contract'
import type { RuntimeWindow } from '../../window-ownership/runtime-window-contract'
import type { WorkspaceLayouts } from '../../workspace-layout/workspace-layouts-contract'
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { TerminalInput } from '../input/terminal-input-contract'
import type { PtyPruning } from '../lifecycle/pty-pruning-contract'
import type { PtyRegistry } from '../lifecycle/pty-registry-contract'
import type { TerminalRecords } from '../records/terminal-records-contract'
import type { TerminalViews } from '../view/terminal-views-contract'
import type { HeadlessScreens } from './headless-screens-contract'
import type { SeededTerminalTitles } from './seeded-terminal-titles'
import type { TerminalOutput } from './terminal-output-contract'

/** Takes each chunk of terminal output through every step, in order. */
export type PtyOutputIngestion = {
  readonly seededTitles: SeededTerminalTitles

  clearAgentTitleAtShell(ptyId: string): Promise<void>
  applyTrackedPtyTitle(
    ptyId: string,
    rawTitle: string,
    normalizedTitle: string,
    meta?: TerminalTitleFactMeta,
    options?: {
      statusOnly?: boolean
      status?: AgentStatus
      deliverPendingMail?: boolean
    }
  ): boolean
  disposePtyTitleTracker(ptyId: string): void
}

export type PtyOutputIngestionDeps = {
  window: RuntimeWindow
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  events: RuntimeEvents
  sessions: SavedSessions
  output: TerminalOutput
  screens: HeadlessScreens
  agents: PaneAgents
  views: TerminalViews
  input: TerminalInput
  mail: AgentMail
  layout: WorkspaceLayouts
  tabs: SessionTabLists
  workers: AgentWorkers
  restarts: PaneRestarts

  pruning: Late<PtyPruning, 'resetStateLeftByExitedProcess'>
  registry: Late<PtyRegistry, 'ensurePtyRecord' | 'recordPtyWorktree'>
}

/** What the runtime service offers its callers from here. */
export const PTY_OUTPUT_INGESTION_API = [
  'emitDaemonPtyTransientFact',
  'ingestSyntheticTitleFrame',
  'notePtyDataGap',
  'onPtyData',
  'setPtyTransientFactDelegation'
] as const
