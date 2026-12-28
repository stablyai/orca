import { RestoredPanesPart } from '../session-lifecycle/restored-panes-part'
import { StartupPromptsPart } from '../workspaces/startup/startup-prompts-part'
import { TerminalLaunchesPart } from '../terminal/launch/terminal-launches-part'
import { AgentResumePart } from '../agent-session/lifecycle/agent-resume-part'
import { MobileTerminalsPart } from '../terminal/launch/mobile-terminals-part'
import { PaneRestartsPart } from '../session-lifecycle/pane-restarts-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'
import type { ConversationParts } from './conversation-parts'
import type { TabParts } from './tab-parts'

export type LaunchParts = ReturnType<typeof createLaunchParts>

/** Every way a terminal or agent starts, starts again or wakes. */
export function createLaunchParts(
  {
    mainSurfaces,
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    budgetCoverage,
    sessions,
    output,
    screens,
    agents,
    views,
    input,
    mail,
    layout,
    tabs,
    tabEdits,
    chatHost,
    chats
  }: GroundParts & TerminalParts & ConversationParts & TabParts,
  later: LateParts
) {
  const restoredPanes = new RestoredPanesPart({
    window,
    host,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    layout,
    tabs,
    launches: later.launches,
    resume: later.resume,
    mobileTerminals: later.mobileTerminals,
    restarts: later.restarts,
    recovery: later.recovery
  })
  const startupPrompts = new StartupPromptsPart({
    window,
    host,
    records,
    events,
    ptyHost,
    output,
    screens,
    agents,
    input,
    tabs,
    launches: later.launches
  })
  const launches = new TerminalLaunchesPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    budgetCoverage,
    sessions,
    agents,
    layout,
    tabs,
    chatHost,
    restoredPanes,
    startupPrompts,
    resume: later.resume,
    registry: later.registry
  })
  const resume = new AgentResumePart({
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
    agents,
    input,
    mail,
    restoredPanes,
    launches,
    workspaces: later.workspaces
  })
  const mobileTerminals = new MobileTerminalsPart({
    mainSurfaces,
    window,
    host,
    records,
    catalog,
    ptyHost,
    sessions,
    tabs,
    tabEdits,
    chats,
    restoredPanes,
    launches,
    resume,
    registry: later.registry
  })
  const restarts = new PaneRestartsPart({
    host,
    orchestration,
    records,
    ptyHost,
    sessions,
    screens,
    agents,
    views,
    input,
    tabs,
    restoredPanes,
    launches,
    resume,
    mobileTerminals,
    recovery: later.recovery
  })
  return { restoredPanes, startupPrompts, launches, resume, mobileTerminals, restarts }
}
