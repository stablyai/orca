import { RuntimeBrowserPart } from '../browser/runtime-browser-part'
import { WorkspaceLayoutsPart } from '../workspace-layout/workspace-layouts-part'
import { SessionTabListsPart } from '../session-tabs/publication/session-tab-lists-part'
import { TerminalQueriesPart } from '../terminal/query/terminal-queries-part'
import { SessionTabEditsPart } from '../session-tabs/session-tab-edits-part'
import { StructuredChatHostPart } from '../session-tabs/chat/structured-chat-host-part'
import { ChatTabsPart } from '../session-tabs/chat/chat-tabs-part'
import { SessionTabClosingPart } from '../session-lifecycle/close/session-tab-closing-part'
import type { LateParts } from './late'
import type { GroundParts } from './ground-parts'
import type { TerminalParts } from './terminal-parts'
import type { ConversationParts } from './conversation-parts'

export type TabParts = ReturnType<typeof createTabParts>

/** Browser pages, layouts, tab lists and the chats shown in them. */
export function createTabParts(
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
    tabEdits: later.tabEdits,
    workspaceCreation: later.workspaceCreation
  })
  const layout = new WorkspaceLayoutsPart({
    orchestration,
    mainSurfaces,
    window,
    host,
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
    stops: later.stops,
    registry: later.registry,
    chats: later.chats
  })
  const tabs = new SessionTabListsPart({
    mainSurfaces,
    window,
    host,
    records,
    catalog,
    ptyHost,
    sessions,
    agents,
    bots,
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
    mainSurfaces,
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
    registry: later.registry,
    workspaceRemoval: later.workspaceRemoval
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
    chats: later.chats,
    commands: later.commands,
    workers: later.workers,
    usageLimits: later.usageLimits,
    threads: later.threads
  })
  const chats = new ChatTabsPart({
    mainSurfaces,
    window,
    host,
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
    recovery: later.recovery,
    layout: later.layout
  })
  const tabClose = new SessionTabClosingPart({
    mainSurfaces,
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
