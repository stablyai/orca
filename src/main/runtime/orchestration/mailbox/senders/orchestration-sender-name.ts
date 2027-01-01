import { senderDispatchLaunch } from './sender-dispatch-launch'
import { agentSessionRecordShownName } from '../../../agent-session/records/agent-session-record-shown-name'
import { readWorkerTerminalHostScope } from '#shared/orchestration/workers/worker-terminal-host-scope'
import { crewDisplayName } from '../../crew/crew-rules'
import type { AgentMessageSender } from '#shared/agent-session/journal/agent-session-message-source'
import { defaultAgentChatLabel } from '#shared/agent-session/conversation-naming/agent-session-chat-label'
import {
  getAgentRowConversationName,
  type ConversationNameTab
} from '#shared/agent-status/presentation/agent-row-conversation-name'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentType } from '#shared/agent-status/contracts/agent-status-types'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { structuredChatDisplayName } from '#shared/agent-session/view/structured-chat-row-name'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'
import type { Bot } from '#shared/bot-types'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { isStructuredWorkerSession } from '../../addressing/orchestration-party'
import { homeBotName } from '../../../../bots/chats/bot-session-tabs'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type {
  TerminalLayoutSnapshot,
  TerminalTab
} from '#shared/workspace-layout/terminal-tab-types'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { DispatchContextRow, FederatedDispatchRow } from '../../db/orchestration-records'
import type { RemoteDispatchRow } from '../../db/remote-owned/remote-dispatch-records'
import { reportedDispatch, reportedRemoteDispatch } from './sender-reported-dispatch'
import {
  resolveLineageRunningSession,
  type AgentSessionRecordReader
} from '../../addressing/session-lineage/structured-session-lineage'
import { logWorkerLaunchObservationFailure } from '../../workers/launch/worker-launch-observation'

export type SenderHookRow = Pick<
  AgentStatusIpcPayload,
  | 'paneKey'
  | 'worktreeId'
  | 'agentType'
  | 'providerSession'
  | 'receivedAt'
  | 'connectionId'
  | 'launchToken'
>

export type MirroredTabs = {
  unifiedTabs?: Readonly<
    Record<string, readonly Pick<Tab, 'contentType' | 'entityId' | 'customLabel' | 'label'>[]>
  >
  tabsByWorktree?: Readonly<
    Record<string, readonly (Pick<TerminalTab, 'id'> & Partial<ConversationNameTab>)[]>
  >
  terminalLayoutsByTabId?: Readonly<
    Record<string, Pick<TerminalLayoutSnapshot, 'root' | 'titlesByLeafId'>>
  >
}

type MirroredTerminalTab = Pick<TerminalTab, 'id'> & Partial<ConversationNameTab>
type MirroredChatTab = Pick<Tab, 'contentType' | 'entityId' | 'customLabel' | 'label'>

export type SenderNamingLayout = {
  root: { type: 'leaf' | 'split' } | null
  titlesByLeafId?: Record<string, string>
}

export function terminalNameInputs(tab: MirroredTerminalTab): MirroredTerminalTab {
  const provider = tab.aiVaultTitle
  return {
    id: tab.id,
    title: tab.title,
    customTitle: tab.customTitle,
    quickCommandLabel: tab.quickCommandLabel,
    generatedTitle: tab.generatedTitle,
    defaultTitle: tab.defaultTitle,
    aiVaultTitle: provider
      ? {
          agent: provider.agent,
          sessionId: provider.sessionId,
          title: provider.title,
          ...(provider.kind ? { kind: provider.kind } : {})
        }
      : provider
  }
}

export function chatNameInputs(tab: MirroredChatTab): MirroredChatTab {
  return {
    contentType: tab.contentType,
    entityId: tab.entityId,
    customLabel: tab.customLabel,
    label: tab.label
  }
}

export function layoutNameInputs(layout: SenderNamingLayout): SenderNamingLayout {
  return {
    root: layout.root ? { type: layout.root.type } : null,
    titlesByLeafId: layout.titlesByLeafId ? { ...layout.titlesByLeafId } : undefined
  }
}

/** Capture naming values, never workspace buffers or editor drafts. */
export function captureMirroredTabs(read: (worktreeId: string) => MirroredTabs | null | undefined) {
  const workspaces = new Map<string, MirroredTabs | null>()
  const terminalTabs = new Map<string, Map<string, MirroredTerminalTab>>()
  const chatTabs = new Map<string, Map<string, MirroredChatTab>>()
  const layouts = new Map<string, SenderNamingLayout | undefined>()
  const session = (id: string) => {
    if (!workspaces.has(id)) {
      const live = read(id)
      const terminals = (live?.tabsByWorktree?.[id] ?? []).map(terminalNameInputs)
      const chats = (live?.unifiedTabs?.[id] ?? []).map(chatNameInputs)
      for (const tab of terminals) {
        const layout = live?.terminalLayoutsByTabId?.[tab.id]
        layouts.set(JSON.stringify([id, tab.id]), layout ? layoutNameInputs(layout) : undefined)
      }
      workspaces.set(
        id,
        live ? { tabsByWorktree: { [id]: terminals }, unifiedTabs: { [id]: chats } } : null
      )
      terminalTabs.set(id, new Map(terminals.toReversed().map((tab) => [tab.id, tab])))
      chatTabs.set(
        id,
        new Map(
          chats
            .filter((tab) => tab.contentType === 'agent-session')
            .toReversed()
            .map((tab) => [tab.entityId, tab])
        )
      )
    }
    return workspaces.get(id)
  }
  return {
    session,
    terminalTab: (worktreeId: string, tabId: string) => terminalTabs.get(worktreeId)?.get(tabId),
    chatTab: (worktreeId: string, sessionId: string) => {
      session(worktreeId)
      return chatTabs.get(worktreeId)?.get(sessionId) ?? null
    },
    layout: (worktreeId: string, tabId: string) => {
      const key = JSON.stringify([worktreeId, tabId])
      if (!layouts.has(key)) {
        const live = read(worktreeId)?.terminalLayoutsByTabId?.[tabId]
        layouts.set(key, live ? layoutNameInputs(live) : undefined)
      }
      return layouts.get(key)
    }
  }
}

export type TerminalSenderNaming = {
  /** The tab as this host mirrors the workspace session. */
  tab: ConversationNameTab | null
  /** Its current pane title; undefined lets a single pane use its mirrored tab title. */
  paneTitle?: string | null
  providerSessionId?: string
  agent: AgentType | null
  /** Its pane, which an active dispatch still names after the handle was reissued. */
  paneKey: string | null
  processIncarnation?: string | null
  hostScope?: string | null
}

export type SenderNamingSources = {
  db: OrchestrationDb | null
  records: AgentSessionRecordReader | null
  /** The chat's tab as this host mirrors the workspace session. */
  chatTab: (worktreeId: string, sessionId: string) => Pick<Tab, 'customLabel' | 'label'> | null
  terminal: (handle: string) => TerminalSenderNaming | null
  generatedTitlesEnabled: boolean
  dispatchLaunch?: (dispatch: DispatchContextRow) => AgentType | null
  /** Its settings and bots: a bot's home names every chat there by the bot. */
  store: SenderNamingStore | null | undefined
}

/** The host store a sender is named from: its settings and its bots. */
export type SenderNamingStore = {
  getSettings?: () => Partial<Pick<GlobalSettings, 'tabAutoGenerateTitle' | 'botsEnabled'>>
  getBots: () => readonly Pick<Bot, 'name' | 'folderWorkspaceId' | 'chatSessionId' | 'shares'>[]
}

/** The person's "generate tab titles" setting, which decides whether a generated title names a tab. */
export function readGeneratedTitlesEnabled(store: SenderNamingStore | null | undefined): boolean {
  return store?.getSettings?.()?.tabAutoGenerateTitle === true
}

type Party = AgentMessageSender['party']

export type SenderObservation = {
  chat: ReturnType<typeof structuredChatNaming>
  terminal: TerminalSenderNaming | null
  dispatch: DispatchContextRow | null
  /** A paired server's worker has no terminal or Dispatch here: its imported mail names the Dispatch it runs. */
  remoteDispatch: RemoteDispatchRow | null
}

/** Dispatch rows the caller already read for a `dispatch:` address; null means it has none. */
export type SenderObservationPreload = {
  role: DispatchContextRow | null
  remote: FederatedDispatchRow | null
}

/** Resolve nullable sources once; a missing observation is shared by both projections. */
export function observeOrchestrationSender(
  party: Party,
  sources: SenderNamingSources,
  reportedDispatchId?: string,
  preloaded?: SenderObservationPreload
): SenderObservation {
  const db = sources.db
  const dispatchId = party.address.startsWith('dispatch:') ? party.address.slice(9) : undefined
  const role = preloaded
    ? (preloaded.role ?? undefined)
    : dispatchId
      ? db?.dispatches.getDispatchContextById(dispatchId)
      : undefined
  const remote = preloaded
    ? (preloaded.remote ?? undefined)
    : dispatchId
      ? db?.federatedDispatches.getFederatedDispatch(dispatchId)
      : undefined
  const scope = readWorkerTerminalHostScope(role?.host_scope)
  const local = !remote && scope.kind !== 'remote' && scope.kind !== 'unreadable'
  const sessionId = !local ? null : (role?.assignee_orca_session_id ?? party.orcaSessionId)
  const chat = sessionId ? structuredChatNaming(sessionId, sources) : null
  const handle = !local ? null : (role?.assignee_handle ?? party.terminalHandle)
  const candidate = handle ? sources.terminal(handle) : null
  const terminal = role
    ? role.process_incarnation &&
      candidate?.processIncarnation === role.process_incarnation &&
      candidate.paneKey === role.assignee_pane_key &&
      (candidate.hostScope ?? null) === role.host_scope
      ? candidate
      : null
    : candidate
  let dispatch: DispatchContextRow | null | undefined = preloaded ? preloaded.role : role
  let remoteDispatch: RemoteDispatchRow | null | undefined
  return {
    chat,
    terminal,
    get remoteDispatch() {
      if (remoteDispatch === undefined) {
        remoteDispatch =
          db && !candidate && !this.dispatch
            ? reportedRemoteDispatch(db, reportedDispatchId, party.address)
            : null
      }
      return remoteDispatch
    },
    get dispatch() {
      if (dispatch === undefined) {
        const paneKey = terminal?.paneKey ?? undefined
        dispatch =
          !db || !handle
            ? null
            : (db.dispatchLookup.getActiveDispatchForTerminal(handle, paneKey) ??
              reportedDispatch(db, reportedDispatchId, handle, paneKey) ??
              null)
      }
      return dispatch
    }
  }
}

/** `reportedDispatchId`: the dispatch the sender's own `worker_done` in the batch names. */
export function orchestrationSenderName(
  party: Party,
  sources: SenderNamingSources,
  reportedDispatchId?: string,
  observation = observeOrchestrationSender(party, sources, reportedDispatchId)
): string | null {
  const { chat, terminal } = observation
  return crewDisplayName(
    liveSenderName(observation, sources),
    observedTaskName(observation, sources.db),
    chat?.fallback,
    terminal?.agent ? formatAgentTypeLabel(terminal.agent) : null
  )
}

/** The name the sender's live chat or terminal tab gives it; null once neither names it. */
export function liveSenderName(
  { chat, terminal }: Pick<SenderObservation, 'chat' | 'terminal'>,
  sources: Pick<SenderNamingSources, 'generatedTitlesEnabled'>
): string | null {
  const terminalName = terminal?.tab
    ? getAgentRowConversationName(
        terminal.tab,
        terminal.agent,
        sources.generatedTitlesEnabled,
        terminal.paneTitle,
        terminal.providerSessionId
      )
    : null
  return crewDisplayName(chat?.ownName, terminalName)
}

function observedTaskName(
  observation: SenderObservation,
  db: OrchestrationDb | null
): string | null {
  const taskId = observation.dispatch?.task_id ?? observation.remoteDispatch?.task_id
  const task = taskId ? db?.tasks.getTask(taskId) : null
  return task?.display_name || task?.task_title || null
}

export function liveSenderAgent(observation: SenderObservation): AgentType | null {
  return observation.chat?.agent || observation.terminal?.agent || null
}

/** Current live kind wins; exact durable dispatch knowledge survives loss of live observations. */
export function orchestrationSenderAgent(
  sources: Pick<SenderNamingSources, 'db' | 'dispatchLaunch'>,
  observation: SenderObservation
): AgentType | null {
  const live = liveSenderAgent(observation)
  if (live) {
    return live
  }
  try {
    const dispatch = observation.dispatch
    if (!dispatch) {
      return observation.remoteDispatch?.agent ?? null
    }
    return sources.db
      ? (sources.dispatchLaunch ?? senderDispatchLaunch(sources.db))(dispatch)
      : null
  } catch (error) {
    logWorkerLaunchObservationFailure(error)
    return null
  }
}

/** Whether a worker runs in this chat, whatever its task's state; false when that can't be read. */
function isWorkerChat(
  sessionId: string,
  { db, records }: Partial<Pick<SenderNamingSources, 'db' | 'records'>>
): boolean {
  try {
    return Boolean(
      db &&
      isOrcaSessionId(sessionId) &&
      isStructuredWorkerSession(sessionId, db, records ?? undefined)
    )
  } catch {
    return false
  }
}

/** A chat's own name (the person's rename, else its saved name), the name it signs mail with (in a bot's
 *  home, the bot's, unless a worker runs in it) and the label its tab falls back to. */
export function structuredChatNaming(
  sessionId: string,
  sources: Pick<SenderNamingSources, 'records' | 'chatTab' | 'store'> &
    Partial<Pick<SenderNamingSources, 'db'>>
): {
  ownName: string | null
  chatName: string | null
  fallback: string
  agent: AgentType
  bot: boolean
  /** The bot whose home this worker's chat is in. */
  workerOfBot: string | null
} | null {
  const running = resolveLineageRunningSession(sources.records, sessionId)
  const record = running.kind === 'here' ? running.record : null
  if (!record) {
    return null
  }
  const { location, provider, conversationNameSource } = record
  const tab = sources.chatTab(location.workspaceId, record.sessionId)
  const fallback = tab?.label.trim() || defaultAgentChatLabel(provider)
  const shown = sources.records ? agentSessionRecordShownName(sources.records, record) : null
  const homeName = homeBotName(sources.store, location.workspaceId)
  const workerOfBot = homeName && isWorkerChat(record.sessionId, sources) ? homeName : null
  const botName = workerOfBot ? null : homeName
  const chatName =
    structuredChatDisplayName(tab?.customLabel, shown, '', conversationNameSource) || null
  return {
    ownName: botName || chatName,
    chatName,
    fallback,
    agent: provider,
    bot: Boolean(botName),
    workerOfBot
  }
}
