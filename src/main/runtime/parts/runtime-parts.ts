import type { OrcaRuntimeService } from '../orca-runtime'
import { createGroundParts } from './ground-parts'
import { createTerminalParts } from './terminal-parts'
import { createConversationParts } from './conversation-parts'
import { createTabParts } from './tab-parts'
import { createLaunchParts } from './launch-parts'
import { createWorkParts } from './work-parts'
import { createSequenceParts } from './sequence-parts'
import type { LateParts } from './late'
import type { RuntimeInputs } from './runtime-inputs'
import type { RuntimeParts } from './runtime-part-list'

/**
 * Builds the runtime's parts. Each part owns one job and its state, and may use any part built before it.
 * A part that must call one built after it gets that one from `later`, which throws if read while building.
 */
export function createRuntimeParts(
  service: OrcaRuntimeService,
  inputs: RuntimeInputs
): RuntimeParts {
  const later: LateParts = {
    records: () => ground.records,
    events: () => ground.events,
    ptyHost: () => terminals.ptyHost,
    sessions: () => terminals.sessions,
    output: () => terminals.output,
    screens: () => terminals.screens,
    agents: () => terminals.agents,
    views: () => terminals.views,
    input: () => terminals.input,
    bots: () => conversations.bots,
    mail: () => conversations.mail,
    browser: () => tabs.browser,
    layout: () => tabs.layout,
    tabs: () => tabs.tabs,
    queries: () => tabs.queries,
    tabEdits: () => tabs.tabEdits,
    chatHost: () => tabs.chatHost,
    chats: () => tabs.chats,
    restoredPanes: () => launches.restoredPanes,
    startupPrompts: () => launches.startupPrompts,
    launches: () => launches.launches,
    resume: () => launches.resume,
    mobileTerminals: () => launches.mobileTerminals,
    restarts: () => launches.restarts,
    stops: () => work.stops,
    commands: () => work.commands,
    workers: () => work.workers,
    recovery: () => work.recovery,
    usageLimits: () => work.usageLimits,
    crew: () => work.crew,
    workspaceRemoval: () => work.workspaceRemoval,
    projects: () => work.projects,
    workspaces: () => work.workspaces,
    threads: () => work.threads,
    sidebar: () => work.sidebar,
    workspaceCreation: () => work.workspaceCreation,
    ingestion: () => sequences.ingestion,
    pruning: () => sequences.pruning,
    registry: () => sequences.registry,
    exits: () => sequences.exits,
    graph: () => sequences.graph
  }

  const ground = createGroundParts(service, inputs, later)
  const terminals = createTerminalParts(ground, later)
  const conversations = createConversationParts({ ...ground, ...terminals }, later)
  const tabs = createTabParts({ ...ground, ...terminals, ...conversations }, later)
  const launches = createLaunchParts({ ...ground, ...terminals, ...conversations, ...tabs }, later)
  const work = createWorkParts(
    { ...ground, ...terminals, ...conversations, ...tabs, ...launches },
    later
  )
  const sequences = createSequenceParts(
    { ...ground, ...terminals, ...conversations, ...tabs, ...launches, ...work },
    later
  )

  return { ...ground, ...terminals, ...conversations, ...tabs, ...launches, ...work, ...sequences }
}
