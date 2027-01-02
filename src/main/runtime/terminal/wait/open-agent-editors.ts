import {
  isAgentEditorInFront,
  isPromptEditorOpen
} from '../../../providers/foreground/prompt-editor'
import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { readLocalPtyRootPid, type ExactAgentName } from './launched-agent-foreground'

// Each key typed in the editor paints, and a waiting task looks at every paint.
const REREAD_MS = 1_000

type OpenAgentEditorsHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getPtyController(): RuntimePtyController | null
  getOutputSequence(ptyId: string): number
  /** A fresh look at what is in front, noted in `seen`. */
  lookInFront(ptyId: string, seen: ExactAgentName): Promise<unknown>
}

type SeenEditor = { incarnationId: string | null; outputSequence: number; readAt: number }

/** Terminals whose agent waits for an editor a person opened from it: text typed there goes into their file. */
export class OpenAgentEditors {
  private readonly seen = new WeakMap<RuntimePtyWorktreeRecord, SeenEditor>()

  constructor(private readonly host: OpenAgentEditorsHost) {}

  /** As last read. Closing an editor paints, so one on an unchanged screen is still open. */
  isOpen(ptyId: string): boolean {
    const pty = this.host.getPty(ptyId)
    const seen = pty && this.seen.get(pty)
    return (
      !!seen &&
      seen.incarnationId === pty.incarnationId &&
      (seen.outputSequence === this.host.getOutputSequence(ptyId) ||
        Date.now() - seen.readAt < REREAD_MS)
    )
  }

  /** `front`: what the caller just saw in front. SSH and WSL terminals read as closed, and Windows
   *  shows only an editor open for the prompt. */
  async read(ptyId: string, front?: ExactAgentName): Promise<boolean> {
    if (this.isOpen(ptyId)) {
      return true
    }
    const pty = this.host.getPty(ptyId)
    if (!pty || pty.connectionId || pty.isWsl) {
      return false
    }
    const { incarnationId } = pty
    const outputSequence = this.host.getOutputSequence(ptyId)
    const open = await this.look(ptyId, incarnationId, front).catch(() => false)
    if (open) {
      // Timed from the answer: on a loaded machine the look itself outlasts `REREAD_MS`.
      this.seen.set(pty, { incarnationId, outputSequence, readAt: Date.now() })
    }
    return open
  }

  private async look(
    ptyId: string,
    incarnationId: string | null,
    front: ExactAgentName = { named: false }
  ): Promise<boolean> {
    if (process.platform === 'win32') {
      const rootPid = await readLocalPtyRootPid(
        this.host.getPtyController(),
        ptyId,
        incarnationId ?? undefined
      )
      return rootPid !== undefined && isPromptEditorOpen(rootPid)
    }
    if (!front.tty) {
      await this.host.lookInFront(ptyId, front)
    }
    const { tty, foregroundPgid } = front
    return !!tty && !!foregroundPgid && isAgentEditorInFront(tty, foregroundPgid)
  }
}
