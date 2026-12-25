import {
  TerminalStopsPart,
  RuntimeCommandsPart,
  AgentWorkersPart,
  WorkerRecoveryPart,
  AgentUsageLimitsPart,
  CrewActivityPart,
  WorkspaceRemovalPart,
  RuntimeProjectsPart,
  RuntimeWorkspacesPart,
  WorkspaceOverviewPart,
  HostMovesPart,
  SidebarInputsPart,
  WorkspaceCreationsPart
} from './unbuilt-parts'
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
    restarts
  }: GroundParts & TerminalParts & ConversationParts & TabParts & LaunchParts,
  later: LateParts
) {
  const stops = new TerminalStopsPart({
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
    recovery: later.recovery,
    usageLimits: later.usageLimits,
    ingestion: later.ingestion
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
    workers,
    registry: later.registry,
    exits: later.exits
  })
  const usageLimits = new AgentUsageLimitsPart({
    window,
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
    chatHost,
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
    restoredPanes,
    resume,
    commands,
    workspaceRemoval,
    projects
  })
  const overview = new WorkspaceOverviewPart({
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    agents,
    input,
    bots,
    mail,
    registry: later.registry
  })
  const hostMoves = new HostMovesPart({
    host,
    records,
    catalog,
    events,
    ptyHost,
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
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    startupPrompts,
    launches,
    commands,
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
    overview,
    hostMoves,
    sidebar,
    workspaceCreation
  }
}
