import { useLatestHandler } from '@/lib/use-latest-handler'
import { moveChatToDone } from '@/lib/workspace/tabs/close/move-chat-to-done'
import { setStructuredAgentSessionDone } from '@/runtime/native-chat/requests/structured-agent-session-set-done'
import type { SavedThread, useThreadHistory } from './thread-history'

/** Moves a thread in or out of Done. A chat moves on its host, which its workspace card reads too,
 *  and its tab closes; a terminal agent moves only here. */
export function useThreadDone(history: ReturnType<typeof useThreadHistory>) {
  const moveHere = useLatestHandler((record: SavedThread, paneKey: string, done: boolean) => {
    // Closing its tab can have moved the row under its saved key.
    const key = [paneKey, `history:${record.key}`].find(
      (candidate) => history.records.get(candidate)?.key === record.key
    )
    return key === undefined ? undefined : history.setDone(key, done)
  })
  return useLatestHandler(async (paneKey: string, done: boolean): Promise<void> => {
    const record = history.records.get(paneKey)
    if (!record || !history.canEdit(record.key)) {
      return
    }
    if (record.chat && done) {
      const outcome = await moveChatToDone(
        { hostId: record.host, worktreeId: record.workspace, sessionId: record.chat },
        { closeWhenDeclined: true }
      )
      if (outcome === 'failed') {
        throw new Error('The chat was not moved to Done')
      }
      // A row the host marked follows its mark.
      if (outcome !== 'declined') {
        return
      }
    } else if (record.chat && record.hostDoneAt !== undefined) {
      await setStructuredAgentSessionDone(record.host, record.chat, false)
    }
    await moveHere(record, paneKey, done)
  })
}
