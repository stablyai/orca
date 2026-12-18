import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AtRestCommandDemand } from './at-rest-command-demand'
import type { AtRestCommandStamp, AtRestCommandStamped } from './at-rest-command-stamp'

/** Fallbacks never replace agent-provided lists; undefined means no provider list. */
export type AtRestCommandScan = {
  commands: AgentSessionSlashCommand[] | undefined
  fromAgent: boolean
}

export type AtRestCommandSource = {
  /** Other hosts must scan their own folders. */
  accepts: (record: AgentSessionRecord) => boolean
  scan: (
    record: AgentSessionRecord,
    cwd: string,
    isCurrent: () => boolean,
    generation: number,
    signal: AbortSignal,
    admitted: () => void,
    demand: AtRestCommandDemand,
    /** The agent reports this answer outdated; the folder rescans without waiting for the TTL. */
    stale: () => void
  ) => Promise<AtRestCommandScan>
  /** A menu open rescans before the TTL once this changes. */
  stamp?: AtRestCommandStamp
  /** Skip passive reads; only explicit menu opens start a scan. */
  requireExplicitRead?: boolean
  scanTimeoutMs?: number
  maxFailedScans?: number | null
  evictUnreadMs?: number | null
  missingWorkspaceIsFailure?: boolean
  resolveWorkspacePath: (workspaceId: string) => Promise<string>
  /** The account a start uses now, read at scan time; absent scans the chat's saved account. */
  resolveAccountHome?: () => Promise<AgentSessionAccountHome>
  label: string
  now?: () => number
  dispose?: () => void
}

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
  demand?: AtRestCommandDemand
  attempt?: AbortController
  lastReadAt: number
  settled: Set<() => void>
  stamped?: AtRestCommandStamped
  restamping?: Promise<void>
}
