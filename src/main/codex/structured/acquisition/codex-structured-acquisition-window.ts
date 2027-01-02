import { CodexAppliedSettings } from '../catalog/codex-structured-applied-settings'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import { CodexPromptRegistry } from '../prompts/codex-prompt-registry'

// Bound events retained before a session can route them.
export const MAX_CODEX_ACQUISITION_BUFFER_OPERATIONS = 1024
const MAX_CODEX_ACQUISITION_BUFFER_BYTES = 4 * 1024 * 1024

/** `unopened`: the chat never opened, so the event goes to its journal instead of a session. */
export type CodexAcquisitionEvent = (unopened?: CodexJournalTranslator) => unknown

export class CodexAcquisitionWindow {
  readonly appliedSettings = new CodexAppliedSettings()
  readonly prompts = new CodexPromptRegistry()
  /** Null until the spawn resolves; the handshake can already emit events. */
  connection: CodexAppServerConnection | null = null
  private readonly buffered: CodexAcquisitionEvent[] = []
  private retainedBytes = 0
  private open = true
  private overflowed = false

  get isOverflowed(): boolean {
    return this.overflowed
  }

  /** False means the buffer closed or overflowed; only published sessions may deliver live. */
  buffer(event: CodexAcquisitionEvent, retainedBytes = 256): boolean {
    if (!this.open) {
      return false
    }
    const bytes = Number.isFinite(retainedBytes) && retainedBytes > 0 ? Math.ceil(retainedBytes) : 1
    if (
      this.buffered.length >= MAX_CODEX_ACQUISITION_BUFFER_OPERATIONS ||
      this.retainedBytes + bytes > MAX_CODEX_ACQUISITION_BUFFER_BYTES
    ) {
      // Refuse the acquisition rather than dropping an event and continuing.
      this.overflowed = true
      this.open = false
      this.buffered.length = 0
      this.retainedBytes = 0
      return false
    }
    this.buffered.push(event)
    this.retainedBytes += bytes
    return true
  }

  drain(): CodexAcquisitionEvent[] {
    this.open = false
    this.retainedBytes = 0
    return this.buffered.splice(0)
  }
}
