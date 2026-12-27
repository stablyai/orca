import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type {
  OrchestrationCompatibilitySshAttachmentAuthority,
  OrchestrationCompatibilitySshTerminal
} from './orchestration-compatibility-authority'
import { randomUUID } from 'node:crypto'

/** The SSH connections orchestration callers arrive through, and the terminal each one speaks for. */
export class OrchestrationSshAttachments {
  readonly attachments = new Map<string, OrchestrationCompatibilitySshAttachmentAuthority>()
  /** Keyed by the attachment that carries each one, so releasing it forgets the terminal. */
  readonly terminals = new Map<string, OrchestrationCompatibilitySshTerminal>()

  constructor(private readonly onTerminalsChanged: () => void) {}

  register(
    targetId: string,
    connectionIncarnation: string,
    terminal?: OrchestrationCompatibilitySshTerminal
  ): OrchestrationCompatibilitySshAttachmentAuthority {
    const authority = Object.freeze({
      kind: 'ssh' as const,
      targetId,
      connectionIncarnation,
      attachmentId: randomUUID()
    })
    this.attachments.set(authority.attachmentId, authority)
    if (terminal) {
      this.terminals.set(authority.attachmentId, Object.freeze({ ...terminal }))
    }
    if (terminal) {
      this.onTerminalsChanged()
    }
    return authority
  }

  release(attachmentId: string): void {
    this.attachments.delete(attachmentId)
    if (this.terminals.delete(attachmentId)) {
      this.onTerminalsChanged()
    }
  }

  /**
   * Only while an attachment holds it, and only for a handle this runtime does not host. Two hosts
   * claiming one handle name nobody: neither may borrow the other's pane or process.
   */
  terminalOf(
    handle: string,
    context?: TerminalIdentityReadContext
  ): OrchestrationCompatibilitySshTerminal | undefined {
    let found: { targetId: string; terminal: OrchestrationCompatibilitySshTerminal } | undefined
    const candidates = context ? context.sshAttachmentIds(handle) : this.terminals.keys()
    for (const attachmentId of candidates) {
      const terminal = this.terminals.get(attachmentId)
      if (!terminal) {
        continue
      }
      const targetId = this.attachments.get(attachmentId)?.targetId
      if (terminal.handle !== handle || !targetId) {
        continue
      }
      if (
        found &&
        (found.targetId !== targetId ||
          found.terminal.paneKey !== terminal.paneKey ||
          found.terminal.processIncarnation !== terminal.processIncarnation)
      ) {
        return undefined
      }
      found = { targetId, terminal }
    }
    return found?.terminal
  }
}
