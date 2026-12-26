import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const SESSION_ID = /^[0-9a-f-]{36}$/

/**
 * Which cloud conversation each chat session continues. A chat session exists before its first
 * message, but the vendor only names its conversation once that message is sent.
 */
export class CloudChatThreadStore {
  constructor(private readonly directory: string) {}

  /** Null when the session is unknown here; a known one may still have no conversation. */
  read(sessionId: string): { threadId: string | null } | null {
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
    const threadId =
      typeof saved === 'object' && saved !== null && 'threadId' in saved ? saved.threadId : null
    return { threadId: typeof threadId === 'string' ? threadId : null }
  }

  write(sessionId: string, threadId: string | null): void {
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const path = this.path(sessionId)
    const next = `${path}.${process.pid}.tmp`
    writeFileSync(next, JSON.stringify({ threadId }), { mode: 0o600 })
    renameSync(next, path)
  }

  private path(sessionId: string): string {
    return join(this.directory, `${sessionId}.json`)
  }
}
