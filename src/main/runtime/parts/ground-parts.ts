import { MainSurfacesPart } from '../terminal/surface/main-surfaces-part'
import { RuntimeWindowPart } from '../window-ownership/runtime-window-part'
import { RuntimeHostPart } from '../construction/runtime-host-part'
import { RuntimeOrchestrationPart } from '../orchestration/runtime-orchestration-part'
import { TerminalRecordsPart } from '../terminal/records/terminal-records-part'
import { WorkspaceLookupsPart } from '../workspaces/catalog/workspace-lookups-part'
import { RuntimeEventsPart } from '../events/runtime-events-part'
import type { OrcaRuntimeService } from '../orca-runtime'
import type { RuntimeInputs } from './runtime-inputs'
import type { LateParts } from './late'

export type GroundParts = ReturnType<typeof createGroundParts>

/** The store, the database, the records and the event bus everything else stands on. */
export function createGroundParts(
  service: OrcaRuntimeService,
  inputs: RuntimeInputs,
  later: LateParts
) {
  const mainSurfaces = new MainSurfacesPart({ tabs: later.tabs })
  const window = new RuntimeWindowPart({
    mainSurfaces,
    key: service,
    records: later.records,
    browser: later.browser,
    layout: later.layout,
    resume: later.resume,
    projects: later.projects,
    graph: later.graph
  })
  const host = new RuntimeHostPart({
    service,
    inputs,
    window,
    ptyHost: later.ptyHost,
    records: later.records,
    events: later.events,
    agents: later.agents,
    browser: later.browser,
    layout: later.layout,
    chats: later.chats,
    commands: later.commands,
    usageLimits: later.usageLimits,
    projects: later.projects
  })
  const orchestration = new RuntimeOrchestrationPart({
    mainSurfaces,
    host,
    records: later.records,
    ptyHost: later.ptyHost,
    agents: later.agents,
    input: later.input,
    bots: later.bots,
    mail: later.mail,
    tabs: later.tabs,
    workers: later.workers,
    usageLimits: later.usageLimits,
    crew: later.crew,
    restarts: later.restarts
  })
  const records = new TerminalRecordsPart({
    mainSurfaces,
    window,
    host,
    orchestration,
    ptyHost: later.ptyHost,
    sessions: later.sessions,
    output: later.output,
    input: later.input,
    mail: later.mail,
    layout: later.layout,
    queries: later.queries,
    chatHost: later.chatHost,
    resume: later.resume,
    workers: later.workers,
    registry: later.registry
  })
  const catalog = new WorkspaceLookupsPart({
    host,
    orchestration,
    records,
    events: later.events,
    sessions: later.sessions,
    tabs: later.tabs,
    commands: later.commands
  })
  const events = new RuntimeEventsPart({
    window,
    host,
    catalog,
    output: later.output,
    bots: later.bots
  })
  return { mainSurfaces, window, host, orchestration, records, catalog, events }
}
