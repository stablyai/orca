import { TerminalStopsPart } from '../terminal/stop/terminal-stops-part'
import { RuntimeCommandsPart } from '../construction/runtime-commands-part'
import { AgentWorkersPart } from '../orchestration/workers/agent-workers-part'
import { WorkerRecoveryPart } from '../orchestration/workers/worker-recovery-part'
import { AgentUsageLimitsPart } from '../agent-session/agent-usage-limits-part'
import { CrewActivityPart } from '../orchestration/crew/crew-activity-part'
import { WorkspaceRemovalPart } from '../workspaces/removal/workspace-removal-part'
import { RuntimeProjectsPart } from '../repositories/runtime-projects-part'
import { RuntimeWorkspacesPart } from '../workspaces/runtime-workspaces-part'
import { ThreadsPart } from '../threads/threads-part'
import { WorkspaceOverviewPart } from '../workspaces/process-listing/workspace-overview-part'
import { HostMovesPart } from '../hosts/host-moves-part'
import { SidebarInputsPart } from '../sidebar-inputs/sidebar-inputs-part'
import { WorkspaceCreationsPart } from '../workspaces/creation/workspace-creations-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'
import type { ConversationParts } from './conversation-parts'
import type { TabParts } from './tab-parts'
import type { LaunchParts } from './launch-parts'

export type WorkParts = ReturnType<typeof createWorkParts>

/** Stopping, commanding and supervising that work, and the workspaces it happens in. */
export function createWorkParts(
  {
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    output,
    screens,
    agents,
    input,
    bots,
    mail,
    browser,
    layout,
    tabs,
    queries,
    tabEdits,
    chatHost,
    chats,
    tabClose,
    restoredPanes,
    startupPrompts,
    launches,
    resume,
    mobileTerminals,
    restarts
  }: GroundParts & TerminalParts & ConversationParts & TabParts & LaunchParts,
  later: LateParts
) {
  const stops = new TerminalStopsPart({
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    agents,
    tabs,
    tabClose,
    restoredPanes,
    resume,
    restarts,
    registry: later.registry
  })
  const commands = new RuntimeCommandsPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    sessions,
    agents,
    layout,
    tabs,
    queries,
    tabEdits,
    chatHost,
    projects: later.projects,
    workspaces: later.workspaces
  })
  const workers = new AgentWorkersPart({
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    output,
    screens,
    agents,
    input,
    mail,
    tabs,
    queries,
    launches,
    recovery: later.recovery,
    usageLimits: later.usageLimits,
    ingestion: later.ingestion,
    restarts
  })
  const recovery = new WorkerRecoveryPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    output,
    input,
    tabs,
    chats,
    mobileTerminals,
    workers,
    registry: later.registry,
    exits: later.exits
  })
  const usageLimits = new AgentUsageLimitsPart({
    window,
    events,
    host,
    orchestration,
    records,
    ptyHost,
    sessions,
    output,
    screens,
    agents,
    input,
    chatHost,
    restarts,
    commands,
    workers,
    recovery
  })
  const crew = new CrewActivityPart({
    window,
    host,
    orchestration,
    records,
    events,
    ptyHost,
    agents,
    input,
    bots,
    mail,
    queries,
    tabClose,
    launches,
    workers
  })
  const workspaceRemoval = new WorkspaceRemovalPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    browser,
    tabs,
    stops,
    commands,
    workspaces: later.workspaces
  })
  const projects = new RuntimeProjectsPart({
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    browser,
    queries,
    stops,
    commands,
    workspaceRemoval,
    workspaceCreation: later.workspaceCreation
  })
  const workspaces = new RuntimeWorkspacesPart({
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    bots,
    layout,
    tabs,
    queries,
    chatHost,
    restoredPanes,
    resume,
    stops,
    commands,
    workspaceRemoval,
    projects
  })
  const threads = new ThreadsPart({
    host,
    records,
    catalog,
    events,
    agents,
    bots,
    mail,
    queries,
    tabClose,
    ptyHost
  })
  const overview = new WorkspaceOverviewPart({
    input,
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    agents,
    bots,
    mail,
    tabs,
    threads,
    registry: later.registry
  })
  const hostMoves = new HostMovesPart({
    host,
    mainSurfaces,
    records,
    catalog,
    events,
    ptyHost,
    tabs,
    stops,
    registry: later.registry
  })
  const sidebar = new SidebarInputsPart({
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    agents,
    tabs,
    stops,
    workspaces
  })
  const workspaceCreation = new WorkspaceCreationsPart({
    commands,
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    startupPrompts,
    launches,
    workers,
    projects,
    workspaces,
    sidebar
  })
  return {
    stops,
    commands,
    workers,
    recovery,
    usageLimits,
    crew,
    workspaceRemoval,
    projects,
    workspaces,
    threads,
    overview,
    hostMoves,
    sidebar,
    workspaceCreation
  }
}
