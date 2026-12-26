import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { AtRestCommandDemand } from './at-rest-command-demand'
import type { AtRestCommandStamped } from './at-rest-command-stamp'

export type AtRestCommandEntry = {
  key: string
  workspaceId: string
  generation: number
  commands?: AgentSessionSlashCommand[]
  fromAgent?: boolean
  /** Failures age the retained answer for earlier retry. */
  scannedAt: number
  failures: number
  scanning: boolean
  /** The running scan's first rows are in `commands`; reads no longer wait for it. */
  listedEarly?: boolean
  demand?: AtRestCommandDemand
  attempt?: AbortController
  lastReadAt: number
  settled: Set<() => void>
  stamped?: AtRestCommandStamped
  restamping?: Promise<void>
}

/** Waits until the entry has rows to read, or for `budgetMs`. */
export function atRestCommandEntryReadable(
  entry: AtRestCommandEntry,
  budgetMs: number
): Promise<void> {
  if (!entry.scanning || entry.listedEarly || budgetMs <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      entry.settled.delete(done)
      resolve()
    }
    const timer = setTimeout(done, budgetMs)
    entry.settled.add(done)
  })
}

/** Only the full answer removes rows, so a rescan never drops the slower ones in between. */
export function withKnownAtRestCommands(
  entry: AtRestCommandEntry,
  commands: AgentSessionSlashCommand[]
): AgentSessionSlashCommand[] {
  const listed = new Set(commands.map(({ name }) => name))
  const known = entry.fromAgent ? (entry.commands ?? []) : []
  return [...commands, ...known.filter(({ name }) => !listed.has(name))]
}
