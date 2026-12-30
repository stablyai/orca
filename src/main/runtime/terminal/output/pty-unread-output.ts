import {
  UnreadTerminalOutput,
  type UnreadOutputReader
} from '#shared/terminal/output/unread-terminal-output'
import type { TerminalDataListener } from './runtime-terminal-stream-consumers'

type UnreadOutputSource = {
  openEscape: string
  seq: number
  numbering: () => number
  subscribe: (listener: TerminalDataListener) => () => void
}

/** Kept only while a viewer reads it. */
export class PtyUnreadOutputs {
  private readonly outputs = new Map<
    string,
    { output: UnreadTerminalOutput; unsubscribe: () => void }
  >()

  /** Call before the viewer subscribes to the output itself, so that this has each block first. */
  retain(
    ptyId: string,
    reader: UnreadOutputReader,
    source: UnreadOutputSource
  ): { output: UnreadTerminalOutput; release: () => void } {
    let entry = this.outputs.get(ptyId)
    if (!entry) {
      const output = new UnreadTerminalOutput(source.openEscape, source.seq, source.numbering)
      entry = { output, unsubscribe: source.subscribe(output.append) }
      this.outputs.set(ptyId, entry)
    }
    const { output, unsubscribe } = entry
    output.readers.add(reader)
    return {
      output,
      release: () => {
        output.release(reader)
        if (output.readers.size === 0 && this.outputs.get(ptyId)?.output === output) {
          this.outputs.delete(ptyId)
          unsubscribe()
        }
      }
    }
  }
}
