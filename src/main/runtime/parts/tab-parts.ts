import {
  RuntimeBrowserPart,
  WorkspaceLayoutsPart,
  SessionTabListsPart,
  TerminalQueriesPart,
  SessionTabEditsPart,
  StructuredChatHostPart,
  ChatTabsPart,
  SessionTabClosingPart
} from './unbuilt-parts'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'
import type { ConversationParts } from './conversation-parts'

export type TabParts = ReturnType<typeof createTabParts>

/** Browser pages, layouts, tab lists and the chats shown in them. */
export function createTabParts(
  {
    window,
    host,
    orchestration,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    screens,
    agents,
    input,
    bots,
    mail
  }: GroundParts & TerminalParts & ConversationParts,
  later: LateParts
) {
  const browser = new RuntimeBrowserPart({
    window,
    host,
    records,
    catalog,
    events,
    sessions,
    layout: later.layout,
    tabs: later.tabs,
    queries: later.queries,
    tabEdits: later.tabEdits
  })
  const layout = new WorkspaceLayoutsPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    sessions,
    browser,
    queries: later.queries,
    tabEdits: later.tabEdits,
    restoredPanes: later.restoredPanes,
    launches: later.launches,
    resume: later.resume,
    restarts: later.restarts,
    stops: later.stops
  })
  const tabs = new SessionTabListsPart({
    window,
    host,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    browser,
    layout,
    chatHost: later.chatHost,
    chats: later.chats,
    startupPrompts: later.startupPrompts,
    sidebar: later.sidebar,
    registry: later.registry,
    graph: later.graph
  })
  const queries = new TerminalQueriesPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    sessions,
    screens,
    input,
    layout,
    tabs,
    restoredPanes: later.restoredPanes,
    launches: later.launches,
    resume: later.resume,
    registry: later.registry
  })
  const tabEdits = new SessionTabEditsPart({
    window,
    host,
    records,
    catalog,
    events,
    ptyHost,
    sessions,
    browser,
    layout,
    tabs,
    queries,
    chatHost: later.chatHost,
    restoredPanes: later.restoredPanes,
    resume: later.resume,
    mobileTerminals: later.mobileTerminals
  })
  const chatHost = new StructuredChatHostPart({
    host,
    orchestration,
    records,
    catalog,
    events,
    agents,
    bots,
    mail,
    queries,
    tabEdits,
    chats: later.chats,
    commands: later.commands,
    workers: later.workers,
    usageLimits: later.usageLimits
  })
  const chats = new ChatTabsPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    tabs,
    tabEdits,
    chatHost,
    launches: later.launches,
    mobileTerminals: later.mobileTerminals,
    commands: later.commands,
    recovery: later.recovery
  })
  const tabClose = new SessionTabClosingPart({
    window,
    host,
    orchestration,
    records,
    catalog,
    ptyHost,
    sessions,
    browser,
    layout,
    tabs,
    tabEdits,
    chats,
    stops: later.stops,
    workers: later.workers
  })
  return { browser, layout, tabs, queries, tabEdits, chatHost, chats, tabClose }
}
