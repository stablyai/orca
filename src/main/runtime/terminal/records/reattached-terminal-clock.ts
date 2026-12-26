import { getPtyExecutionHost } from '#shared/terminal/pty/lifecycle/terminal-execution-host'
import { awaitReattachedTerminalPaint } from '../input/terminal-command-paint-record'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'

/** A reattached live process may print nothing; its silence is observed quiet from the first attach of this generation. */
export function startReattachedOutputClock(
  pty: RuntimePtyWorktreeRecord | null | undefined,
  attached?: { pid?: number | null; incarnationId?: string }
): void {
  if (pty && pty.lastOutputAt === null) {
    pty.outputObservedSince ??= Date.now()
  }
  // Why from the attach reply: discovery may never list this session (no refresh at reattach, or
  // another owner's failed inventory), and an old owner's rest-title read needs its root.
  if (pty && attached?.pid && attached.pid > 0 && getPtyExecutionHost(pty.ptyId) === null) {
    pty.adoptedRootProcess = {
      incarnationId: attached.incarnationId ?? pty.incarnationId,
      pid: attached.pid
    }
  }
  awaitReattachedTerminalPaint(pty, Date.now())
}
