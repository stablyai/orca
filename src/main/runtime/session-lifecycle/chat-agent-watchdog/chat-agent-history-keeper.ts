import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ChatAgentWatchdogState } from '../../../../shared/native-chat/agent-presence/chat-agent-watchdog-policy'
import { ChatAgentHistoryStore } from './chat-agent-history-store'
import { readChatAgentHistoryExcerpt } from './chat-agent-history-snapshot'
import { withSessionFileCheck } from './chat-agent-session-file-check'

/** Saves a chat's history excerpt when its agent stops, while the agent's session file is still there, and answers
 *  whether a restart can carry it once that file is gone. */
export class ChatAgentHistoryKeeper {
  private readonly store: ChatAgentHistoryStore
  /** `${paneKey}\0${sessionId}` already saved in this run. */
  private readonly saved = new Set<string>()

  constructor(userDataPath: string) {
    this.store = new ChatAgentHistoryStore(userDataPath)
  }

  /** The watchdog's new verdict: an agent that stopped gets its history saved once per session. */
  noteState(paneKey: string, state: ChatAgentWatchdogState): void {
    const { sessionId, transcriptPath } = state
    const { agent } = state
    if (state.phase === 'running' || !sessionId || !transcriptPath || !isTuiAgent(agent)) {
      return
    }
    const key = `${paneKey}\0${sessionId}`
    if (this.saved.has(key)) {
      return
    }
    this.saved.add(key)
    void readChatAgentHistoryExcerpt(agent, sessionId, transcriptPath).then((text) =>
      text ? this.store.put(paneKey, { sessionId, text, savedAt: Date.now() }) : undefined
    )
  }

  /** The verdict a client reads: whether the session file is gone, and whether Orca kept the history. */
  async describe(paneKey: string, state: ChatAgentWatchdogState): Promise<ChatAgentWatchdogState> {
    const checked = await withSessionFileCheck(state)
    if (!checked.sessionFileMissing) {
      return checked
    }
    return (await this.store.get(paneKey)) ? { ...checked, savedHistory: true } : checked
  }

  async text(paneKey: string): Promise<string | null> {
    return (await this.store.get(paneKey))?.text ?? null
  }
}
