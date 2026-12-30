// Runs in the journal's workers only: a row can be tens of megabytes, so main never holds one.
import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, openSync, writeFileSync } from 'node:fs'
import { CHAT_MOVE_LIMIT } from '#shared/rpc-contract/chat-move/chat-move-params'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type { JournalForkPreparationResult } from './journal-fork-preparation'

/** One line for the header, one per row, one with the row count; later entries may follow it. */
export class ChatMoveWriter {
  private readonly fd: number
  private readonly digest = createHash('sha256')
  private byteLength = 0

  constructor(source: { path: string; sessionId: string; installationId: string }) {
    this.fd = openSync(source.path, 'wx', 0o600)
    try {
      this.line({ version: 1, sessionId: source.sessionId, installationId: source.installationId })
    } catch (error) {
      this.close()
      throw error
    }
  }

  write(step: JournalForkPreparationResult): JournalForkPreparationResult {
    if (step.kind === 'page') {
      for (const { identity, ...row } of step.items) {
        this.line({ itemId: agentJournalItemKey(identity), ...row })
      }
      return { kind: 'progress', sourceReleased: true }
    }
    if (step.kind === 'complete') {
      this.line({ rows: step.count })
      fsyncSync(this.fd)
      return { ...step, file: { byteLength: this.byteLength, sha256: this.digest.digest('hex') } }
    }
    return step
  }

  close(): void {
    closeSync(this.fd)
  }

  private line(value: unknown): void {
    const bytes = Buffer.from(`${JSON.stringify(value)}\n`)
    this.byteLength += bytes.length
    if (this.byteLength > CHAT_MOVE_LIMIT) {
      throw new Error('chat_move_too_large')
    }
    this.digest.update(bytes)
    writeFileSync(this.fd, bytes)
  }
}
