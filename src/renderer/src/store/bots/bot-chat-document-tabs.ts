import { callBotRpc } from '@/lib/bot-hosts'
import { readHostBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { registerEditorWatchConsumer } from '@/components/editor/external-changes/watching/source-control-watch-consumers'
import type { AppState } from '@/store/types'
import type { StoreObserverHost } from '../store-observer-installers'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { isStructuredTab } from '../../../../shared/agent-session/view/structured-agent-session-tab'
import { botOfHomeWorkspace } from '../../../../shared/bots/bot-homes'
import {
  BOT_CHAT_NOTE_BODY,
  BOT_CHAT_RECORDS_DIRECTORY,
  BOT_CHAT_RESULTS,
  type BotChatDocuments
} from '../../../../shared/bots/bot-chat-documents'
import {
  botDocumentRelativePath,
  closeBotDocumentViews,
  documentsGroup,
  enforceBrowserOrder,
  openDocument,
  restoreChatSplit,
  samePath,
  type PlacedDocuments,
  type Selection
} from './bot-chat-document-placement'

type Scope = { workspaceId: string; botId: string; chat: Selection | null }
const placedByWorkspace = new Map<string, PlacedDocuments>()
const notesByTab = new Map<string, string>()
let scope: Scope | null = null

export type BotChatResultPlacement = {
  groupId: string
  homeFolder: string
  isCurrent: () => boolean
}

export function botChatResultPlacement(
  workspaceId: string | null,
  path: string
): BotChatResultPlacement | null {
  const placed = workspaceId ? placedByWorkspace.get(workspaceId) : undefined
  if (
    !placed ||
    scope?.workspaceId !== workspaceId ||
    !samePath(path, placed.documents.resultsListPath)
  ) {
    return null
  }
  return {
    groupId: placed.groupId,
    homeFolder: placed.documents.homeFolder,
    isCurrent: () =>
      scope?.workspaceId === workspaceId &&
      placedByWorkspace.get(placed.workspaceId)?.groupId === placed.groupId
  }
}

export function showSelectedBotChatNote(
  store: StoreObserverHost,
  tab: { id: string; worktreeId: string }
): void {
  const state = store.getState()
  const note = notesByTab.get(tab.id)
  const placed = placedByWorkspace.get(tab.worktreeId)
  if (
    note &&
    placed &&
    state.activeWorktreeId === tab.worktreeId &&
    state.groupsByWorktree[tab.worktreeId]?.some((group) => group.id === placed.groupId)
  ) {
    openDocument(store, placed, note, true)
  }
}

function activeBotWorkspace(state: AppState): Scope | null {
  const workspaceId = state.activeWorktreeId
  const bot = botOfHomeWorkspace(readHostBots(LOCAL_EXECUTION_HOST_ID), workspaceId)
  if (!workspaceId || !bot || bot.shareViewer) {
    return null
  }
  const groups = state.groupsByWorktree[workspaceId] ?? []
  const tabs = state.unifiedTabsByWorktree[workspaceId] ?? []
  const chatInGroup = (id: string | undefined) => {
    const active = groups.find((group) => group.id === id)?.activeTabId
    return tabs.find(
      (tab) =>
        tab.id === active &&
        isStructuredTab(tab) &&
        (!tab.executionHostId || tab.executionHostId === LOCAL_EXECUTION_HOST_ID)
    )
  }
  const previous = scope?.workspaceId === workspaceId ? scope.chat : null
  const tab =
    chatInGroup(state.activeGroupIdByWorktree[workspaceId]) ??
    (previous ? tabs.find((tab) => tab.id === previous.tabId) : undefined) ??
    groups.map((group) => chatInGroup(group.id)).find(Boolean)
  return {
    workspaceId,
    botId: bot.id,
    chat: tab
      ? { workspaceId, botId: bot.id, sessionId: tab.entityId, groupId: tab.groupId, tabId: tab.id }
      : null
  }
}

function sameScope(left: Scope | null, right: Scope | null): boolean {
  return (
    left?.workspaceId === right?.workspaceId &&
    left?.botId === right?.botId &&
    left?.chat?.sessionId === right?.chat?.sessionId &&
    left?.chat?.groupId === right?.chat?.groupId &&
    left?.chat?.tabId === right?.chat?.tabId
  )
}

function notePathMatchesSession(path: string, docs: BotChatDocuments, sessionId: string): boolean {
  const spec =
    sessionId === docs.legacyHomeSessionId
      ? BOT_CHAT_NOTE_BODY
      : `${BOT_CHAT_RECORDS_DIRECTORY}/${sessionId}/${BOT_CHAT_NOTE_BODY}`
  return botDocumentRelativePath(path, docs) === spec
}

function fileChangeIsResults(path: string, docs: BotChatDocuments): boolean {
  const relative = botDocumentRelativePath(path, docs)
  if (relative === BOT_CHAT_RESULTS || relative === BOT_CHAT_RECORDS_DIRECTORY) {
    return true
  }
  const parts = relative?.split('/') ?? []
  return (
    parts[0] === BOT_CHAT_RECORDS_DIRECTORY &&
    (parts.length === 2 || (parts.length === 3 && parts[2] === BOT_CHAT_RESULTS))
  )
}

export function installBotChatDocumentTabs(store: StoreObserverHost): void {
  if (typeof window === 'undefined' || !window.api?.fs?.onFsChanged) {
    return
  }

  let queued = false
  let request = 0
  let refresh = false
  let releaseWatch: (() => void) | undefined
  let watchedHome: string | undefined
  const removed = new Map<string, { workspaceId: string; sessionId: string }>()

  function watch(scope: Scope | null, home?: string): void {
    if (home === watchedHome) {
      return
    }
    releaseWatch?.()
    watchedHome = home
    releaseWatch =
      scope && home
        ? registerEditorWatchConsumer('bot-chat-results', {
            worktreeId: scope.workspaceId,
            worktreePath: home,
            runtimeEnvironmentId: null,
            connectionId: undefined
          })
        : undefined
  }

  async function load(next: Scope, fromFileChange: boolean): Promise<void> {
    const sequence = ++request
    const { workspaceId, chat } = next
    const { documents } = await callBotRpc<{ documents: BotChatDocuments | null }>(
      { hostId: LOCAL_EXECUTION_HOST_ID },
      'bots.chatDocuments',
      { botId: next.botId, ...(chat ? { sessionId: chat.sessionId } : {}) }
    )
    const state = store.getState()
    if (scope !== next || sequence !== request || state.activeWorktreeId !== workspaceId) {
      return
    }
    if (!documents) {
      placedByWorkspace.delete(workspaceId)
      watch(null)
      return
    }
    watch(next, documents.homeFolder)
    const old = placedByWorkspace.get(workspaceId)
    if (fromFileChange && old && old.documents.resultsRevision === documents.resultsRevision) {
      return
    }

    const sourceGroup = chat?.groupId ?? state.activeGroupIdByWorktree[workspaceId]
    const keepGroup =
      old &&
      (chat
        ? !fromFileChange && restoreChatSplit(state, chat, old.groupId)
        : state.groupsByWorktree[workspaceId]?.some((group) => group.id === old.groupId))
    const groupId = keepGroup
      ? old.groupId
      : documentsGroup(state, workspaceId, sourceGroup, documents, old?.groupId)
    if (!groupId) {
      return
    }
    const placed = { workspaceId, documents, groupId }
    placedByWorkspace.set(workspaceId, placed)
    closeBotDocumentViews(
      store.getState(),
      placed,
      (path) =>
        !samePath(path, documents.resultsListPath) &&
        botDocumentRelativePath(path, documents)?.endsWith(`/${BOT_CHAT_RESULTS}`) === true &&
        fileChangeIsResults(path, documents)
    )
    if (chat && documents.bodyPath && !fromFileChange) {
      notesByTab.set(chat.tabId, documents.bodyPath)
      openDocument(store, placed, documents.bodyPath, true)
    }
    if (documents.resultsRevision && old?.documents.resultsRevision !== documents.resultsRevision) {
      openDocument(store, placed, documents.resultsListPath, fromFileChange)
    }
    enforceBrowserOrder(store, placed)
  }

  function reconcile(): void {
    queued = false
    const state = store.getState()
    for (const [tabId, closed] of removed) {
      if (!state.unifiedTabsByWorktree[closed.workspaceId]?.some((tab) => tab.id === tabId)) {
        const placed = placedByWorkspace.get(closed.workspaceId)
        const note = notesByTab.get(tabId)
        if (placed) {
          closeBotDocumentViews(store.getState(), placed, (path) =>
            note
              ? samePath(path, note)
              : notePathMatchesSession(path, placed.documents, closed.sessionId)
          )
        }
        notesByTab.delete(tabId)
      }
    }
    removed.clear()

    const next = activeBotWorkspace(store.getState())
    const changed = !sameScope(next, scope)
    if (changed && next?.workspaceId !== scope?.workspaceId) {
      watch(null)
    }
    if (changed) {
      scope = next
    }
    if (scope && (changed || refresh)) {
      void load(scope, !changed).catch((error: unknown) => {
        console.warn('[bot-chat-documents]', error)
      })
    }
    refresh = false
    for (const current of placedByWorkspace.values()) {
      enforceBrowserOrder(store, current)
    }
  }

  function schedule(): void {
    if (!queued) {
      queued = true
      queueMicrotask(reconcile)
    }
  }

  subscribeToBotChanges(schedule)
  store.subscribe((state, previous) => {
    if (state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree) {
      for (const workspaceId of placedByWorkspace.keys()) {
        const before = previous.unifiedTabsByWorktree[workspaceId] ?? []
        const after = state.unifiedTabsByWorktree[workspaceId] ?? []
        if (before === after) {
          continue
        }
        for (const tab of before) {
          if (isStructuredTab(tab) && !after.some((candidate) => candidate.id === tab.id)) {
            removed.set(tab.id, { workspaceId, sessionId: tab.entityId })
          }
        }
      }
    }
    if (
      state.activeWorktreeId !== previous.activeWorktreeId ||
      state.groupsByWorktree !== previous.groupsByWorktree ||
      state.activeGroupIdByWorktree !== previous.activeGroupIdByWorktree ||
      state.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree
    ) {
      schedule()
    }
  })
  window.api.fs.onFsChanged((event) => {
    const current = scope && placedByWorkspace.get(scope.workspaceId)
    if (
      current &&
      !event.connectionId &&
      samePath(event.worktreePath, current.documents.homeFolder) &&
      event.events.some(
        (change) =>
          change.kind === 'overflow' ||
          fileChangeIsResults(change.absolutePath, current.documents) ||
          (change.oldAbsolutePath && fileChangeIsResults(change.oldAbsolutePath, current.documents))
      )
    ) {
      refresh = true
      schedule()
    }
  })
  schedule()
}
