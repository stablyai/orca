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
  /** Each pane's latest stop, `${sessionId}\0${exitAt}`; only its read may save, and only once. */
  private readonly latestStop = new Map<string, string>()
  private readonly saved = new Set<string>()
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
    // One save per stop: a resumed session that stops again saves its newer turns. A read that found nothing is
    // retried on the stop's next verdict; a slower read of an earlier stop never replaces a later one's.
    const stop = `${sessionId}\0${state.exit?.at ?? ''}`
    const savedKey = `${paneKey}\0${stop}`
    if (this.saved.has(savedKey) || this.latestStop.get(paneKey) === stop) {
      return
    }
    this.latestStop.set(paneKey, stop)
    void readChatAgentHistoryExcerpt(agent, sessionId, transcriptPath).then(async (text) => {
      if (this.latestStop.get(paneKey) !== stop) {
        return
      }
      // A failed save stays unsaved, so the stop's next verdict retries it.
      if (text && (await this.store.put(paneKey, { sessionId, text, savedAt: Date.now() }))) {
        this.saved.add(savedKey)
      }
      if (this.latestStop.get(paneKey) === stop) {
        this.latestStop.delete(paneKey)
      }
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
    const openKeys = new Set(open)
    // A read still in flight for a closed chat must not save its excerpt back.
    for (const paneKey of this.latestStop.keys()) {
      if (!openKeys.has(paneKey)) {
        this.latestStop.delete(paneKey)
      }
    }
    void this.store.retain(openKeys, Date.now() - HISTORY_MAX_AGE_MS)
  }
}
