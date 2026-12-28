import { TerminalViewsPart } from '../terminal/view/terminal-views-part'
import { PtyHostPart } from '../terminal/lifecycle/pty-host-part'
import { PtyBudgetCoveragePart } from '../terminal/lifecycle/pty-budget-coverage-part'
import { SavedSessionsPart } from '../workspaces/session-hosts/saved-sessions-part'
import { TerminalOutputPart } from '../terminal/output/terminal-output-part'
import { HeadlessScreensPart } from '../terminal/output/headless-screens-part'
import { PaneAgentsPart } from '../agent-session/status/pane-agents-part'
import { TerminalInputPart } from '../terminal/input/terminal-input-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'

export type TerminalParts = ReturnType<typeof createTerminalParts>

/** What runs in a terminal, what it shows, and who may write to it. */
export function createTerminalParts(
  { mainSurfaces, window, host, orchestration, records, catalog, events }: GroundParts,
  later: LateParts
) {
  const ptyHost = new PtyHostPart({
    mainSurfaces,
    host,
    orchestration,
    records,
    catalog,
    events,
    sessions: later.sessions,
    screens: later.screens,
    agents: later.agents,
    tabs: later.tabs,
    queries: later.queries,
    startupPrompts: later.startupPrompts,
    workers: later.workers,
    sidebar: later.sidebar,
    pruning: later.pruning,
    registry: later.registry
  })
  const budgetCoverage = new PtyBudgetCoveragePart({ host, records, ptyHost })
  const sessions = new SavedSessionsPart({
    mainSurfaces,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    tabs: later.tabs
  })
  const output = new TerminalOutputPart({
    host,
    records,
    events,
    ptyHost,
    screens: later.screens,
    agents: later.agents,
    input: later.input,
    mail: later.mail
  })
  const screens = new HeadlessScreensPart({
    window,
    host,
    records,
    ptyHost,
    output,
    agents: later.agents,
    views: later.views,
    input: later.input,
    tabs: later.tabs,
    workers: later.workers,
    recovery: later.recovery,
    ingestion: later.ingestion,
    pruning: later.pruning,
    registry: later.registry
  })
  const agents = new PaneAgentsPart({
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    output,
    screens,
    input: later.input,
    mail: later.mail,
    tabs: later.tabs,
    resume: later.resume,
    workers: later.workers,
    ingestion: later.ingestion
  })
  const views = new TerminalViewsPart({
    window,
    host,
    records,
    ptyHost,
    sessions,
    screens,
    agents,
    layout: later.layout,
    commands: later.commands
  })
  const input = new TerminalInputPart({
    mainSurfaces,
    host,
    orchestration,
    records,
    ptyHost,
    output,
    screens,
    agents,
    views,
    mail: later.mail,
    queries: later.queries,
    startupPrompts: later.startupPrompts,
    resume: later.resume,
    workers: later.workers
  })
  return { ptyHost, budgetCoverage, sessions, output, screens, agents, views, input }
}
