import { join } from 'node:path'
import type { CloudChatTurnEnd } from './cloud-chat-turn'

const SESSION_ID = /^[0-9a-f-]{36}$/

export type CloudChatThread = {
  threadId: string | null
  readTo: string | null
  /** Set from each message until its turn is seen to end. */
  unsettled: boolean
  /** How the newest turn ended; null while one runs, and after one that failed. */
  end: CloudChatTurnEnd | null
  /** The first message, until the vendor names its conversation. After a stop the next one brings it along. */
  stoppedStart: string | null
}

const ENDS: readonly unknown[] = [
  'completed',
  'stopped',
  'unread',
  'question'
] satisfies CloudChatTurnEnd[]
const isEnd = (value: unknown): value is CloudChatTurnEnd => ENDS.includes(value)

/** Where the bridges keep their threads, under Orca's own state. */
export function cloudChatThreadsDirectory(stateDirectory: string): string {
  return join(stateDirectory, 'cloud-chats')
}

/** Null for anything that isn't a session id, which never reaches the file system. */
export function cloudChatThreadPath(directory: string, sessionId: string): string | null {
  return SESSION_ID.test(sessionId) ? join(directory, `${sessionId}.json`) : null
}

export function parseCloudChatThread(text: string): CloudChatThread {
  const saved: unknown = JSON.parse(text)
  const {
    threadId,
    readTo,
    unsettled,
    end,
    stoppedStart
  }: { [Key in keyof CloudChatThread]?: unknown } = Object(saved)
  return {
    threadId: typeof threadId === 'string' ? threadId : null,
    readTo: typeof readTo === 'string' ? readTo : null,
    unsettled: unsettled === true,
    end: isEnd(end) ? end : null,
    stoppedStart: typeof stoppedStart === 'string' ? stoppedStart : null
  }
}
