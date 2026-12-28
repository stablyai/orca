import { removeFolderContextFile } from '../../../acp/launch/acp-folder-context-file'
import type { ZcodeInputIdentity } from '../timeline/zcode-timeline-translator'

const MAX_INSTRUCTION_BYTES = 100 * 1024

export class ZcodeSessionInstructions {
  private context = new AbortController()
  private delivered = false
  private sending?: {
    input: ZcodeInputIdentity
    written: boolean
    done: PromiseWithResolvers<void>
  }

  constructor(private readonly text: string) {}

  get signal(): AbortSignal {
    return this.context.signal
  }

  get prefix(): string {
    return this.delivered ? '' : this.text
  }

  pendingBefore(input: ZcodeInputIdentity): Promise<void> | undefined {
    return this.sending?.input === input ? undefined : this.sending?.done.promise
  }

  beginDelivery(input: ZcodeInputIdentity): boolean {
    if (this.sending) {
      return this.sending.input === input
    }
    if (!this.delivered) {
      this.sending = { input, written: false, done: Promise.withResolvers<void>() }
    }
    return true
  }

  markWritten(input: ZcodeInputIdentity): void {
    if (this.sending?.input === input) {
      this.sending.written = true
    }
  }

  finishDelivery(input: ZcodeInputIdentity, confirmed: boolean): void {
    if (this.sending?.input !== input) {
      return
    }
    this.delivered = confirmed
    this.sending.done.resolve()
    this.sending = undefined
  }

  compacted(): void {
    const previous = this.context
    this.context = new AbortController()
    this.delivered = false
    // An unwritten input keeps its place while it goes back through host admission.
    if (this.sending?.written) {
      this.finishDelivery(this.sending.input, false)
    }
    previous.abort()
  }
}

export async function prepareZcodeInstructions(cwd: string, text: string | null) {
  if (text && Buffer.byteLength(text) > MAX_INSTRUCTION_BYTES) {
    throw new Error(
      "This chat's instructions exceed ZCode's 100 KB limit. Shorten them before starting the chat."
    )
  }

  // Older Orca builds left ZCode's managed block in the shared workspace.
  await removeFolderContextFile(cwd, 'AGENTS.md', 'ZCode')
  return text ? `<orca_context>\n${text}\n</orca_context>\n\n` : undefined
}
