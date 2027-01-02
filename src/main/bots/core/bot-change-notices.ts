import { agentBackgroundWait } from '#shared/agent-status/lifecycle/agent-background-wait'
import type { AgentTransitionDetector } from '../../agent-hooks/observations/agent-transition-detector'
import { createChatOrcaSessionIdResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatPaneKeySessionId } from '#shared/agent-session/view/chat-pane-address'
import { structuredAgentSessionIdOfTab } from '#shared/agent-session/view/structured-agent-session-tab'
import {
  addBotChange,
  botChangeNotice,
  pendingBotChanges,
  type BotChangeKind,
  type PendingBotChanges,
  type BotChangeScope,
  type BotNeedsYouCounts
} from '#shared/bots/core/bot-change-scope'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'

// `botsChanged` goes out on the next tick after a change, so an owner's click shows at once; later
// changes in the following quiet window go out together at its end, instead of one notice each. Each
// notice says which bots and which kinds of change it covers, so a reader of another bot skips it.

const BOT_CHANGE_NOTICE_DELAY_MS = 500

export type BotChangeNoticeDeps = {
  emit: (scope: BotChangeScope) => void
  /** A host without bots has no reader for the notice. */
  hasBots: () => boolean
  /** Counted for a notice that may move them, so no window re-reads the bot list for its badges; null
   *  when they can't be read. */
  needsYouCounts?: () => Promise<BotNeedsYouCounts | null>
  delayMs?: number
}

export class BotChangeNotices {
  private timer: ReturnType<typeof setTimeout> | null = null
  /** The changes no notice has covered yet, each kind with its own bots. */
  private pending: PendingBotChanges | null = null
  /** The last notice still waiting on its count: notices leave in order behind it. */
  private sending: Promise<void> | null = null
  /** Waiting out a quiet window, and whether this window was already cut short. */
  private quiet = false
  private hurried = false

  constructor(private readonly deps: BotChangeNoticeDeps) {}

  /** A bot, its automations or the work that feeds its Activity may have changed: these bots (all
   *  when unnamed), and this kind of change (any when unnamed). */
  changed(scope: BotChangeScope = {}): void {
    if (!this.deps.hasBots()) {
      return
    }
    this.enqueue(scope)
  }

  /** The owner is asked something: what is pending goes out now, not at the window's end. Once per
   *  window, so many asks in a row at most double the notices. */
  hurry(): void {
    if (this.timer && this.pending && this.quiet && !this.hurried) {
      clearTimeout(this.timer)
      this.hurried = true
      this.wait(0)
    }
  }

  /** A bot was saved or removed. The last one may be gone, and whoever shows it has to hear that. */
  written(): void {
    this.enqueue({ kinds: ['bot'] })
  }

  /** Connector settings have readers even when this host has no bots. */
  connectorStatusChanged(): void {
    this.enqueue({ kinds: ['settings'] })
  }

  private enqueue(scope: BotChangeScope): void {
    this.pending ??= pendingBotChanges()
    addBotChange(this.pending, scope)
    if (!this.timer) {
      // The next tick, so one call's several writes go out as one notice.
      this.wait(0)
    }
  }

  private wait(ms: number): void {
    this.quiet = ms > 0
    this.timer = setTimeout(() => {
      this.timer = null
      if (ms > 0) {
        this.hurried = false
      }
      const pending = this.pending
      if (pending) {
        this.pending = null
        this.send(botChangeNotice(pending))
        this.wait(this.deps.delayMs ?? BOT_CHANGE_NOTICE_DELAY_MS)
      }
    }, ms)
    this.timer.unref?.()
  }

  private send(scope: BotChangeScope): void {
    const count = this.deps.needsYouCounts
    // An unscoped notice re-reads the whole list anyway. A failed count sends the notice bare, and
    // its readers read the list instead.
    const counted = count && scope.kinds?.includes('items') ? count().catch(() => null) : undefined
    if (!counted && !this.sending) {
      this.deps.emit(scope)
      return
    }
    const sending: Promise<void> = (this.sending ?? Promise.resolve())
      .then(() => counted)
      .then((needsYou) => this.deps.emit(needsYou ? { ...scope, needsYou } : scope))
      .catch((error: unknown) => console.warn('[bots] sending a change notice failed', error))
      .finally(() => {
        if (this.sending === sending) {
          this.sending = null
        }
      })
    this.sending = sending
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.pending = null
  }
}

type AgentPhaseChange = { kind: string; paneKey: string; workspace: { worktreeId: string } | null }

/** Which bot a pane works for, as the host can tell. */
export type BotPaneFacts = {
  /** The bot whose home `worktreeId` is, or whose home a worktree sits under (its agents work for it). */
  botOfWorkspace: (worktreeId: string) => string | null
  /** The bot whose chat, worker or run a pane is. */
  botOfPane: (paneKey: string) => string | null
  /** The bot group room whose member the pane is, by group id; null when it is none's. */
  groupRoomOf: (sessionId: string) => string | null
  /** A Dispatch's worker pane. */
  terminalDispatch: (paneKey: string) => string | undefined
  workerPhase: (key: string, coveredBot: string | null, broadcast: boolean) => void
  /** Reads the chats of bots never read yet; false when one can't be read, so a worker pane may be an
   *  unread bot's. */
  readEveryBot: () => boolean
}

/** The notices one phase change makes: its bot's (a chat's status, a worker's), its group room's.
 *  None for a pane no bot or group shows, such as a chat or terminal agent outside every bot home.
 *  A worker's phase is its worker's state too, so readers of workers (items) re-read for it. */
export function botPhaseChangeScopes(
  change: AgentPhaseChange,
  facts: BotPaneFacts
): BotChangeScope[] {
  const scopes: BotChangeScope[] = []
  const worktreeId = change.workspace?.worktreeId
  const find = (): string | null =>
    (worktreeId ? facts.botOfWorkspace(worktreeId) : null) ?? facts.botOfPane(change.paneKey)
  if (change.kind === 'observed') {
    const botId = find()
    return botId ? [{ botIds: [botId], kinds: ['status'] }] : []
  }
  const worker = facts.terminalDispatch(change.paneKey)
  // A worker no read bot claims may be a never-read bot's: read those once, then look again.
  let botId = find()
  let everyBotRead = true
  if (!botId && worker) {
    everyBotRead = facts.readEveryBot()
    botId = everyBotRead ? find() : null
  }
  const tabId = parsePaneKey(change.paneKey)?.tabId
  const sessionId = tabId ? structuredAgentSessionIdOfTab(tabId) : null
  const key = worker ?? (sessionId && createChatOrcaSessionIdResolver()(sessionId))
  if (key) {
    facts.workerPhase(key, worker ? botId : null, !everyBotRead)
  }
  const kinds: BotChangeKind[] = worker ? ['status', 'workers'] : ['status']
  if (botId) {
    scopes.push({ botIds: [botId], kinds })
  } else if (!everyBotRead) {
    // It may be an unread bot's worker: every bot's readers hear of it.
    scopes.push({ kinds })
  }
  const groupId = sessionId ? facts.groupRoomOf(sessionId) : null
  if (groupId) {
    scopes.push({ kinds: ['groups'], groupIds: [groupId] })
  }
  return scopes
}

// A chat can switch between replying and waiting on a command without leaving the working phase.
export function followAgentPhasesForBots(
  transitions: Pick<AgentTransitionDetector, 'subscribe' | 'phaseOf'>,
  notices: Pick<BotChangeNotices, 'changed'>,
  facts: BotPaneFacts & { hasBots: () => boolean }
): () => void {
  const waiting = new Set<string>()
  return transitions.subscribe((change, row) => {
    const { paneKey } = change
    const wasWaiting = waiting.has(paneKey)
    const waits = !!row && agentBackgroundWait(row) !== null
    if (waits !== wasWaiting) {
      if (waits) {
        waiting.add(paneKey)
      } else {
        waiting.delete(paneKey)
      }
    }
    if (
      change.kind === 'observed' &&
      (waits === wasWaiting ||
        change.phase !== 'working' ||
        transitions.phaseOf(paneKey) !== 'working')
    ) {
      return
    }
    if (facts.hasBots()) {
      for (const scope of botPhaseChangeScopes(change, facts)) {
        notices.changed(scope)
      }
    }
  })
}

/** A worker's new worktree, made with its lineage at the point the list hears worktreesChanged, is a
 *  bot's new worker row; a removed one leaves its Activity. Only the bots it concerns hear of it. */
export function followWorktreeLifecycleForBots(
  onWorktreeLifecycle: (listener: (event: { worktreeId: string }) => void) => () => void,
  notices: Pick<BotChangeNotices, 'changed'>,
  scopeOf: (worktreeId: string) => BotChangeScope | null
): () => void {
  return onWorktreeLifecycle((event) => {
    const scope = scopeOf(event.worktreeId)
    if (scope) {
      notices.changed(scope)
    }
  })
}

export type BotAgentListPaneFacts = {
  hasBots: () => boolean
  botOfHomeWorkspace: (worktreeId: string) => string | null
  workspaceOfSession: (sessionId: string) => string | null
  hasSessionRecords: () => boolean
  workspaceOfPane: (paneKey: string) => string | null
  botOfSession?: (sessionId: string) => string | null
}

/** Bots whose chats' unread marks may have changed for these `agentListChanged` panes.
 *  Returns `undefined` when any bot's unread marks may have changed (whole-list reset, or a chat
 *  pane whose workspace cannot be determined before the session record store opens). */
export function botIdsForAgentListPanes(
  paneKeys: ReadonlySet<string> | null,
  facts: BotAgentListPaneFacts
): string[] | undefined {
  if (!facts.hasBots()) {
    return []
  }
  if (paneKeys === null) {
    return undefined
  }
  const botIds = new Set<string>()
  for (const paneKey of paneKeys) {
    const tabId = parsePaneKey(paneKey)?.tabId
    const sessionId =
      chatPaneKeySessionId(paneKey) ?? (tabId ? structuredAgentSessionIdOfTab(tabId) : null)
    if (!sessionId) {
      continue
    }
    const workspaceId = facts.workspaceOfSession(sessionId) ?? facts.workspaceOfPane(paneKey)
    if (workspaceId) {
      const botId = facts.botOfHomeWorkspace(workspaceId)
      if (botId) {
        botIds.add(botId)
      }
      continue
    }
    const indexedBotId = facts.botOfSession?.(sessionId) ?? null
    if (indexedBotId) {
      botIds.add(indexedBotId)
      continue
    }
    if (!facts.hasSessionRecords()) {
      return undefined
    }
  }
  return [...botIds]
}
