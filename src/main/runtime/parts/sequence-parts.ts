import { PtyOutputIngestionPart } from '../terminal/output/pty-output-ingestion-part'
import { PtyPruningPart } from '../terminal/lifecycle/pty-pruning-part'
import { PtyEndingPart } from '../terminal/lifecycle/pty-ending-part'
import { PtyRegistryPart } from '../terminal/lifecycle/pty-registry-part'
import { PtyExitsPart } from '../terminal/lifecycle/pty-exits-part'
import { WindowGraphPart } from '../session-graph/window-graph-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'
import type { ConversationParts } from './conversation-parts'
import type { TabParts } from './tab-parts'
import type { LaunchParts } from './launch-parts'
import type { WorkParts } from './work-parts'

/** The long ordered flows that touch most other parts: output, exit, registration and the window graph. */
export function createSequenceParts(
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
    views,
    input,
    mail,
    layout,
    tabs,
    tabClose,
    restoredPanes,
    startupPrompts,
    launches,
    mobileTerminals,
    stops,
    workers,
    recovery,
    usageLimits,
    hostMoves,
    sidebar,
    workspaceCreation
  }: GroundParts & TerminalParts & ConversationParts & TabParts & LaunchParts & WorkParts,
  later: LateParts
) {
  const ingestion = new PtyOutputIngestionPart({
    window,
    orchestration,
    records,
    events,
    sessions,
    output,
    screens,
    agents,
    views,
    input,
    mail,
    layout,
    tabs,
    workers,
    pruning: later.pruning,
    registry: later.registry
  })
  const pruning = new PtyPruningPart({
    host,
    orchestration,
    records,
    ptyHost,
    output,
    screens,
    input,
    mail,
    layout,
    tabs,
    startupPrompts,
    workers,
    recovery,
    usageLimits,
    ingestion
  })
  const ending = new PtyEndingPart({
    mainSurfaces,
    host,
    orchestration,
    records,
    ptyHost,
    output,
    screens,
    views,
    input,
    mail,
    tabs,
    tabClose,
    restoredPanes,
    stops,
    workers,
    pruning
  })
  const registry = new PtyRegistryPart({
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    layout,
    tabs,
    launches,
    mobileTerminals,
    recovery,
    sidebar,
    workspaceCreation,
    pruning
  })
  const exits = new PtyExitsPart({
    records,
    hostMoves,
    sidebar,
    workspaceCreation,
    ending
  })
  const graph = new WindowGraphPart({
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    ptyHost,
    sessions,
    output,
    agents,
    mail,
    tabs,
    startupPrompts,
    sidebar,
    registry
  })
  return { ingestion, pruning, ending, registry, exits, graph }
}
