import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ChatAgentWatchdogState } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import { ChatAgentHistoryStore } from './chat-agent-history-store'
import { readChatAgentHistoryExcerpt } from './chat-agent-history-snapshot'
import { withSessionFileCheck } from './chat-agent-session-file-check'

const HISTORY_MAX_AGE_MS = 30 * 24 * 60 * 60_000

/** Saves a chat's history excerpt when its agent stops, while the agent's session file is still there, and answers
 *  whether a restart can carry it once that file is gone. */
export class ChatAgentHistoryKeeper {
  private readonly store: ChatAgentHistoryStore
  /** `${paneKey}\0${sessionId}\0${exitAt}` already saved in this run. */
  private readonly saved = new Set<string>()
  /** Each pane's newest stop whose read is running: an older read finishing later never replaces it. */
  private readonly reading = new Map<string, string>()
  /** Until the watchdog's records are restored, every chat Orca lost with them would look closed. */
  private recordsRestored = false

  constructor(userDataPath: string) {
    this.store = new ChatAgentHistoryStore(userDataPath)
  }

  /** The watchdog's new verdict: each stop of an agent saves its history, while its session file still exists. */
  noteState(paneKey: string, state: ChatAgentWatchdogState): void {
    const { sessionId, transcriptPath, agent } = state
    if (state.phase === 'running' || !sessionId || !transcriptPath || !isTuiAgent(agent)) {
      return
    }
    // One save per stop: a resumed session that stops again saves its newer turns.
    const key = `${paneKey}\0${sessionId}\0${state.exit?.at ?? ''}`
    if (this.saved.has(key) || this.reading.get(paneKey) === key) {
      return
    }
    this.reading.set(paneKey, key)
    // Marked saved only once read: a transcript not yet flushed or briefly unreadable is retried on the next verdict.
    void readChatAgentHistoryExcerpt(agent, sessionId, transcriptPath).then((text) => {
      if (this.reading.get(paneKey) !== key) {
        return undefined
      }
      this.reading.delete(paneKey)
      if (!text) {
        return undefined
      }
      this.saved.add(key)
      return this.store.put(paneKey, { sessionId, text, savedAt: Date.now() })
    })
  }

  /** The verdict a client reads: whether the session file is gone, and whether Orca kept that session's history. */
  async describe(paneKey: string, state: ChatAgentWatchdogState): Promise<ChatAgentWatchdogState> {
    const checked = await withSessionFileCheck(state)
    if (!checked.sessionFileMissing) {
      return checked
    }
    return (await this.text(paneKey, state.sessionId))
      ? { ...checked, savedHistory: true }
      : checked
  }

  /** The saved history of exactly this session; another session's never stands in for it. */
  async text(paneKey: string, sessionId: string | null): Promise<string | null> {
    const saved = await this.store.get(paneKey)
    return saved && sessionId && saved.sessionId === sessionId ? saved.text : null
  }

  /** The saved history a restart may carry: only once the session file is gone, and only that session's. */
  async savedText(paneKey: string, state: ChatAgentWatchdogState): Promise<string | null> {
    const described = await this.describe(paneKey, state)
    return described.savedHistory ? this.text(paneKey, state.sessionId) : null
  }

  markRecordsRestored(): void {
    this.recordsRestored = true
  }

  /** Drops the history of chats that are closed (no watchdog record) or saved too long ago. */
  retain(open: Iterable<string>): void {
    if (!this.recordsRestored) {
      return
    }
    void this.store.retain(new Set(open), Date.now() - HISTORY_MAX_AGE_MS)
  }
}
