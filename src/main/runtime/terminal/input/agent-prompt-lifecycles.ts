import type { AgentStatus } from '#shared/agent-status/title/agent-title-core'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { findLastCompleteOscTitleRange } from '../output/terminal-osc-title-range'
import { extractLastOscTitle } from '#shared/agent-status/title/osc-title-extraction'
import type { TitleDisplayClear } from '../../workspaces/process-listing/runtime-worktree-status-projection'

export type AgentPromptLifecycle = {
  status: AgentStatus | null
  workingSequence: number
  updatedAt: number
}

type AgentPromptLifecyclesHost = {
  /** The stale-working timer's display-only clear, while it stands. */
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
  classifyTitle(ptyId: string, rawTitle: string): AgentStatus | null
}

/** Counts each terminal agent's turns and permission stops, so a prompt can tell its own turn from an earlier one. */
export class AgentPromptLifecycles {
  private readonly lifecycles = new Map<string, AgentPromptLifecycle>()
  private readonly permissionSequences = new Map<string, number>()
  /** Reported permissions not yet counted: only a caught-up screen tells an Antigravity OSC wait from a dialog. */
  private readonly unjudgedPermissions = new Map<string, number>()
  /** When each PTY's process started; hook statuses at or before it belong to its predecessor. */
  private readonly explicitStatusFloors = new Map<string, number>()

  constructor(private readonly host: AgentPromptLifecyclesHost) {}

  get(ptyId: string): AgentPromptLifecycle | undefined {
    return this.lifecycles.get(ptyId)
  }

  permissionSequence(ptyId: string): number {
    return this.permissionSequences.get(ptyId) ?? 0
  }

  explicitStatusFloor(ptyId: string): number | undefined {
    return this.explicitStatusFloors.get(ptyId)
  }

  record(ptyId: string, status: AgentStatus | null): void {
    if (status === 'permission') {
      this.unjudgedPermissions.set(ptyId, (this.unjudgedPermissions.get(ptyId) ?? 0) + 1)
    } else if (status !== null) {
      // The wait ended before any screen could discount it.
      this.countReportedPermissions(ptyId)
    }
    const current = this.lifecycles.get(ptyId)
    // Why projected: main recorded a stale-working clear here, so the next working status after
    // one starts a new turn for prompt verification, as it did there.
    const previousStatus = getDisplayPromptLifecycle(
      current,
      this.host.getTitleDisplayClear(ptyId)
    )?.status
    const updatedAt = Date.now()
    if (!current) {
      this.lifecycles.set(ptyId, {
        status,
        workingSequence: status === 'working' ? 1 : 0,
        updatedAt
      })
      return
    }
    this.lifecycles.set(ptyId, {
      status,
      workingSequence:
        current.workingSequence + (status === 'working' && previousStatus !== 'working' ? 1 : 0),
      updatedAt
    })
  }

  recordPermissionObservation(ptyId: string): void {
    this.permissionSequences.set(ptyId, this.permissionSequence(ptyId) + 1)
  }

  countReportedPermissions(ptyId: string): void {
    const unjudged = this.unjudgedPermissions.get(ptyId)
    if (unjudged) {
      this.permissionSequences.set(ptyId, this.permissionSequence(ptyId) + unjudged)
      this.unjudgedPermissions.delete(ptyId)
    }
  }

  discountReportedPermissions(ptyId: string): void {
    this.unjudgedPermissions.delete(ptyId)
  }

  restoreByteOrder(ptyId: string, titleInput: string, lastPayloadTitleOffset: number | null): void {
    if (lastPayloadTitleOffset === null) {
      return
    }
    const titleRange = findLastCompleteOscTitleRange(titleInput)
    if (!titleRange || titleRange.end <= lastPayloadTitleOffset) {
      return
    }
    const title = extractLastOscTitle(titleInput)
    if (title === null) {
      return
    }
    // Explicit-first, as the title observer classified it: a program's activity outranks the glyph.
    const status = this.host.classifyTitle(ptyId, title)
    const current = this.lifecycles.get(ptyId)
    if (!current || current.status === status) {
      return
    }
    this.lifecycles.set(ptyId, {
      status,
      workingSequence:
        current.workingSequence + (status === 'working' && current.status !== 'working' ? 1 : 0),
      updatedAt: Date.now()
    })
  }

  /** Forgets the replaced process's turns and starts a new hook-status floor. */
  startGeneration(ptyId: string): void {
    this.forgetTurns(ptyId)
    this.explicitStatusFloors.set(ptyId, Date.now())
  }

  forgetTurns(ptyId: string): void {
    this.lifecycles.delete(ptyId)
    this.permissionSequences.delete(ptyId)
    this.unjudgedPermissions.delete(ptyId)
  }

  forgetExplicitStatusFloor(ptyId: string): void {
    this.explicitStatusFloors.delete(ptyId)
  }
}
