import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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

/**
 * Which cloud conversation each chat session continues. A chat session exists before its first
 * message, but the vendor only names its conversation once that message is sent.
 */
export class CloudChatThreadStore {
  constructor(private readonly directory: string) {}

  /** Null when the session is unknown here; a known one may still have no conversation. */
  read(sessionId: string): CloudChatThread | null {
    if (!SESSION_ID.test(sessionId)) {
      return null
    }
    let text: string
    try {
      text = readFileSync(this.path(sessionId), 'utf8')
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        return null
      }
      throw error
    }
    const saved: unknown = JSON.parse(text)
    const {
      threadId,
      readTo,
      unsettled,
      end
    }: { threadId?: unknown; readTo?: unknown; unsettled?: unknown; end?: unknown } = Object(saved)
    return {
      threadId: typeof threadId === 'string' ? threadId : null,
      readTo: typeof readTo === 'string' ? readTo : null,
      unsettled: unsettled === true,
      end: isEnd(end) ? end : null
    }
  }

  write(sessionId: string, thread: CloudChatThread): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const path = this.path(sessionId)
    const next = `${path}.${process.pid}.tmp`
    writeFileSync(next, JSON.stringify(thread), { mode: 0o600 })
    renameSync(next, path)
  }

  private path(sessionId: string): string {
    return join(this.directory, `${sessionId}.json`)
  }
}
