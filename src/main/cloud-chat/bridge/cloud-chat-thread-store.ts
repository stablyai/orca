import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import {
  cloudChatThreadPath,
  parseCloudChatThread,
  type CloudChatThread
} from './cloud-chat-thread'
import { isFileMissing } from '../../../shared/errors/errno-code'

/**
 * Which cloud conversation each chat session continues. A chat session exists before its first
 * message, but the vendor only names its conversation once that message is sent.
 */
export class CloudChatThreadStore {
  constructor(private readonly directory: string) {}

  /** Null when the session is unknown here; a known one may still have no conversation. */
  read(sessionId: string): CloudChatThread | null {
    const path = cloudChatThreadPath(this.directory, sessionId)
    if (!path) {
      return null
    }
    try {
      return parseCloudChatThread(readFileSync(path, 'utf8'))
    } catch (error) {
      if (isFileMissing(error)) {
        return null
      }
      throw error
    }
  }

  write(sessionId: string, thread: CloudChatThread): void {
    const path = cloudChatThreadPath(this.directory, sessionId)
    if (!path) {
      throw new Error('Not a chat session id.')
    }
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const next = `${path}.${process.pid}.tmp`
    writeFileSync(next, JSON.stringify(thread), { mode: 0o600 })
    renameSync(next, path)
  }
}
