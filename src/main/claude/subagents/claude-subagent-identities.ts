import { ClaudeTaskInvocations } from '../background-tasks/claude-task-invocations'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { ClaudeSubagentIds } from './claude-subagent-id-aliases'
import type { ClaudeJournaledSubagents } from './claude-subagent-journaled-identities'
import {
  ClaudeSubagentLinkage,
  type ClaudeAgentLinkageSource,
  type ClaudeSubagentLinkageSource
} from './claude-subagent-linkage'
import { readClaudeSubagentTaskFrame } from './claude-subagent-task-frames'
import {
  ClaudeForkedCommandReports,
  type ClaudeForkedCommandReportsDeps
} from './claude-forked-command-reports'

/** Bound live run attribution; older entries can fall back to journaled attempts. */
const MAX_KNOWN_SUBAGENTS = 1024

type KnownSubagent = { run: string | null; attempt: number }

export type ClaudeSubagentIdentitiesDeps = {
  /** Top-level spawn calls can still receive an announcement; sidechain-only calls cannot. */
  isForwardedParentTool?: (toolUseId: string) => boolean
  /** Resolve grandchildren through the child that journaled their spawn call. */
  childOwnerRefOf?: (toolUseId: string) => string | null
  journaled?: ClaudeJournaledSubagents
  taskInvocations?: ClaudeTaskInvocations
  /** A fresh launch whose forked commands' own transcripts this acquisition may follow. */
  forkedCommands?: Pick<
    ClaudeForkedCommandReportsDeps,
    'sink' | 'route' | 'writable' | 'turnScope'
  > | null
}

export class ClaudeSubagentIdentities {
  private readonly ids: ClaudeSubagentIds
  private readonly known = new BoundedMap<string, KnownSubagent>({
    maxEntries: MAX_KNOWN_SUBAGENTS
  })
  readonly taskInvocations: ClaudeTaskInvocations
  readonly linkage: ClaudeSubagentLinkageSource & ClaudeAgentLinkageSource
  readonly forkedCommands: ClaudeForkedCommandReports | null

  constructor(private readonly deps: ClaudeSubagentIdentitiesDeps) {
    this.taskInvocations = deps.taskInvocations ?? new ClaudeTaskInvocations(deps.journaled)
    this.ids = new ClaudeSubagentIds(deps.journaled?.canonical)
    this.forkedCommands = deps.forkedCommands
      ? new ClaudeForkedCommandReports({
          ...deps.forkedCommands,
          attemptOf: (taskId) => this.known.get(taskId)?.attempt ?? 0,
          parentOf: (taskId) => this.parentOf(taskId),
          taskInvocations: this.taskInvocations
        })
      : null
    this.linkage = new ClaudeSubagentLinkage({
      ids: this.ids,
      trackedFor: (canonicalId) => {
        const attempt =
          this.known.get(canonicalId)?.attempt ?? deps.journaled?.attempt(canonicalId) ?? 0
        return attempt > 0 ? { attempt } : null
      },
      isForwardedParentTool: deps.isForwardedParentTool,
      childOwnerRefOf: deps.childOwnerRefOf,
      parentTaskOf: this.parentOf,
      spawnRefOf: (canonicalId) => this.known.get(canonicalId)?.run ?? null
    })
  }

  parentOf = (id: string, run?: string): string | undefined =>
    this.taskInvocations.parentOf(id, run)

  observeFrame(message: Record<string, unknown>): boolean {
    const task = this.observeTaskFrame(message)
    // After the announcement, which gives a followed fork its attempt.
    this.forkedCommands?.observe(message)
    return task
  }

  private observeTaskFrame(message: Record<string, unknown>): boolean {
    if (message.type !== 'system') {
      this.aliasForkedCommandRef(message)
      return false
    }
    this.taskInvocations.observe(message)
    const frame = readClaudeSubagentTaskFrame(message)
    if (!frame) {
      return false
    }
    if (frame.excluded) {
      for (const id of [frame.taskId, frame.toolUseId]) {
        if (id !== null) {
          this.ids.exclude(id)
        }
      }
      return true
    }
    if (this.ids.isExcluded(frame.taskId, frame.toolUseId)) {
      return true
    }
    if (frame.toolUseId) {
      this.ids.alias(frame.toolUseId, frame.taskId)
    }
    if (
      frame.announcesSubagent &&
      this.taskInvocations.selection(message, frame.taskId)?.acceptsStart !== false
    ) {
      this.announce(frame.taskId, frame.toolUseId)
    }
    return true
  }

  /** A kept subagent launched before this app started: its start isn't replayed, so its launch
   *  (from its saved roster row) names it, as the start would have. */
  adoptKept(taskId: string, toolUseId: string): void {
    this.ids.alias(toolUseId, taskId)
    if (!this.known.has(taskId)) {
      const attempt = Math.max(1, this.deps.journaled?.attempt(taskId) ?? 0)
      this.known.set(taskId, { run: toolUseId, attempt })
    }
  }

  /** A forked command's messages name `forked-command-<name>`, which its task frames never
   *  mention; `agent_id` is that task's id. */
  private aliasForkedCommandRef(message: Record<string, unknown>): void {
    const ref = message.parent_tool_use_id
    const agentId = message.agent_id
    if (
      typeof ref === 'string' &&
      ref.startsWith('forked-command-') &&
      typeof agentId === 'string' &&
      this.taskInvocations.get(agentId)?.forkedCommand === true
    ) {
      this.ids.alias(ref, agentId)
    }
  }

  dispose(): void {
    this.forkedCommands?.dispose()
    this.ids.clear()
    this.known.clear()
  }

  /** Count new spawn calls after the latest live or journaled attempt. */
  private announce(taskId: string, run: string | null): void {
    const known = this.known.get(taskId)
    if (known && (run === null || run === known.run)) {
      return
    }
    const previous = known?.attempt ?? this.deps.journaled?.attempt(taskId) ?? 0
    this.known.set(taskId, { run, attempt: previous + 1 })
  }
}
