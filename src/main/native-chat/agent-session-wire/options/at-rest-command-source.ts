import type { AgentSessionSlashCommand } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AtRestCommandDemand } from './at-rest-command-demand'
import type { AtRestCommandStamp } from './at-rest-command-stamp'

/** Background enrichment still running after base commands returned; supports streaming updates and cancellation. */
export type AtRestCommandPending = {
  done: Promise<void>
  onUpdate: (publish: (commands: AgentSessionSlashCommand[]) => void) => () => void
  cancel: () => void
}

/** Fallbacks never replace agent-provided lists; undefined means no provider list. */
export type AtRestCommandScan = {
  commands: AgentSessionSlashCommand[] | undefined
  fromAgent: boolean
  /** Passive scan skipped explicit-only enrichment; the next explicit menu open should rescan. */
  needsExplicitRescan?: boolean
  pending?: AtRestCommandPending
}

export type AtRestCommandSource = {
  /** Other hosts must scan their own folders. */
  accepts: (record: AgentSessionRecord) => boolean
  /** Optional cache-key discriminator when sessions in the same folder see different commands. */
  cacheScope?: (record: AgentSessionRecord) => string | undefined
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
