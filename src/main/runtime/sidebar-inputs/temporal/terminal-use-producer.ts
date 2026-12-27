import {
  readWorkspaceRecord,
  writeWorkspaceRecord,
  type WorkspaceRecordStore
} from '../../workspaces/metadata/workspace-activity-records'
import type { AgentPaneWorkspace } from '../../../agent-hooks/observations/agent-transition-detector'

/** At most one write per workspace per minute; cleanup judges idleness in days. */
export const TERMINAL_USE_THROTTLE_MS = 60_000

type TerminalUseRecord = { lastTerminalUseAt?: number }

export type TerminalUseStore = WorkspaceRecordStore<
  TerminalUseRecord,
  { lastTerminalUseAt: number }
>

export type TerminalUseSources = {
  store: () => TerminalUseStore | null
  /** The workspace a PTY belongs to on this host, or null when this host does not know it. */
  workspaceOfPty: (ptyId: string) => AgentPaneWorkspace | null
  isWriteFenced: (worktreeId: string) => boolean
}

/** Stamp terminal use on the owning host for window/phone/CLI input and phone attach; output never counts. */
export class TerminalUseProducer {
  private readonly writtenAt = new Map<string, number>()

  private lastSweepAt = -Infinity

  constructor(private readonly sources: TerminalUseSources) {}

  noteTerminalUse(ptyId: string, now: number): void {
    const workspace = this.sources.workspaceOfPty(ptyId)
    if (!workspace) {
      return
    }
    const key = `${workspace.sshHostId ?? ''}|${workspace.worktreeId}`
    const last = this.writtenAt.get(key)
    if (last !== undefined && now - last < TERMINAL_USE_THROTTLE_MS) {
      return
    }
    // Throttled even when nothing is written, so a fenced or recordless workspace stays cheap.
    if (this.writtenAt.size > 64 && now - this.lastSweepAt >= TERMINAL_USE_THROTTLE_MS) {
      this.lastSweepAt = now
      for (const [entryKey, ts] of this.writtenAt) {
        if (now - ts >= TERMINAL_USE_THROTTLE_MS) {
          this.writtenAt.delete(entryKey)
        }
      }
    }
    this.writtenAt.set(key, now)
    // A WSL move only takes this machine's projects.
    if (!workspace.sshHostId && this.sources.isWriteFenced(workspace.worktreeId)) {
      return
    }
    const store = this.sources.store()
    // Only a workspace with a record is written; writing would create one for a stale id.
    const record = readWorkspaceRecord(store, workspace)
    if (!record) {
      return
    }
    // A clock rollback can put a swept stamp back inside the throttle window.
    const stamp = record.lastTerminalUseAt
    if (now < this.lastSweepAt && stamp !== undefined && now - stamp < TERMINAL_USE_THROTTLE_MS) {
      this.writtenAt.set(key, stamp)
      return
    }
    writeWorkspaceRecord(store, workspace, { lastTerminalUseAt: now })
  }
}
