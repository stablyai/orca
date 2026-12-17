import { loadWslMoveFence } from '../quiescence/wsl-move-scope-guard'
import { loadWslMovedChatRecord } from './wsl-moved-chat-record'

/** The move fence, then the moved-chat record checked against it, before any runtime reader runs. */
export async function loadWslMoveFenceAndMovedChats(userDataPath: string): Promise<void> {
  loadWslMoveFence(userDataPath)
  await loadWslMovedChatRecord(userDataPath)
}
