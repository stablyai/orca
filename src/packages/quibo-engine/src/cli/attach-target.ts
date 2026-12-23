import { EngineError } from '../contracts'

/** The fields `terminal.list` gives that say which agent a terminal holds. */
export type AttachCandidate = {
  handle: string
  title?: string | null
  /** A person's own name for the pane. */
  paneTitle?: string
  worktreePath?: string
  connected: boolean
  /** Missing when the app cannot tell which agent runs there, or that one does. */
  agentIdentity?: string
  /** Missing on older apps, where `connected` can stay true after the end. */
  verdict?: string | null
}

function describe(terminal: AttachCandidate): string {
  const { handle, agentIdentity, paneTitle, title, worktreePath } = terminal
  return ['', handle, agentIdentity ?? 'unknown', paneTitle || title, worktreePath]
    .filter((part) => part !== undefined && part !== null)
    .join('  ')
}

/** The only live agent, else the only live terminal. Never picks among several. */
export function onlyAttachTarget<T extends AttachCandidate>(
  terminals: readonly T[],
  truncated: boolean
): T {
  if (truncated) {
    throw new EngineError('invalid', 'Too many terminals to be sure of one: use --worktree')
  }
  const live = terminals.filter(({ connected, verdict }) => connected && verdict !== 'exited')
  const agents = live.filter(({ agentIdentity }) => agentIdentity)
  const candidates = agents.length > 0 ? agents : live
  if (candidates.length > 1) {
    throw new EngineError(
      'invalid',
      [
        `${candidates.length} terminals run there. Name one with --terminal:`,
        ...candidates.map(describe)
      ].join('\n')
    )
  }
  if (!candidates[0]) {
    throw new EngineError('not-found', 'No agent terminal runs there')
  }
  return candidates[0]
}
