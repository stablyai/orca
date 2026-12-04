import type { AgentSessionBackgroundTask } from '../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  boundCodexCommandDescription,
  codexChildCommandDescription
} from '../../../../shared/agent-hook-listener/providers/codex/codex-child-command-description'
import type { CodexBackgroundTaskEvent } from './codex-background-task-frames'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import '../items/codex-structured-item-translation'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexAbandonedCommand } from '../prompts/codex-prompt-registry'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { codexPrimaryCommandTaskId } from '../../../../shared/agent-session/view/structured-session-foreground-commands'
import { codexCommandOutlivesTurn } from '../items/codex-command-lifecycle'
import { codexExactCommandDisplay } from './codex-command-exact-display'
import {
  createStructuredCommandOccurrence,
  endStructuredCommandOccurrence,
  type StructuredCommandOccurrence
} from '../../../native-chat/agent-session-wire/command-details/structured-command-occurrence'

const MAX_SETTLED_COMMANDS = 128

type Command = {
  threadId: string
  turnId: string | null
  backgrounded: boolean
  task: AgentSessionBackgroundTask
  /** Codex's id for the command's process, which a background-terminal stop names. */
  processId?: string
  /** This accepted start; every restatement of the command carries the same one. */
  occurrence: StructuredCommandOccurrence
}

export type CodexBackgroundCommandChange =
  | {
      type: 'started'
      threadId: string
      turnId: string | null
      backgrounded: boolean
      task: AgentSessionBackgroundTask
      processId?: string
      /** Weak, so a queued edge never keeps the command or its text alive. */
      occurrence?: WeakRef<StructuredCommandOccurrence>
    }
  | { type: 'ended'; threadId: string; taskId: string }

/** A live command as a liveness check against Codex's background-terminal list reads it. */
export type CodexCommandLiveness = {
  key: string
  threadId: string
  itemId: string
  /** It outlived the turn that launched it, so only a background terminal can still run it. */
  backgrounded: boolean
  processId?: string
}

export class CodexBackgroundCommandTracker {
  private readonly commands = new Map<string, Command>()
  private readonly byThread = new Map<string, Set<string>>()
  private readonly settled = new Set<string>()

  constructor(private readonly primaryThreadId: string) {}

  observe(event: CodexBackgroundTaskEvent): CodexBackgroundCommandChange | null {
    const parsed = this.parse(event)
    if (!parsed || this.settled.has(parsed.key)) {
      return null
    }
    const { key, command, completed } = parsed
    if (completed) {
      return this.end(key)
    }
    // A duplicate start leaves the first occurrence and its text untouched.
    if (this.commands.has(key)) {
      return null
    }
    command.occurrence = createStructuredCommandOccurrence(parsed.exact)
    this.commands.set(key, command)
    const thread = this.byThread.get(command.threadId) ?? new Set<string>()
    thread.add(key)
    this.byThread.set(command.threadId, thread)
    return this.liveChange(command)
  }

  /** A surviving process becomes background work when the turn that launched it ends. */
  endTurn(threadId: string, turnId: string): CodexBackgroundCommandChange[] {
    const backgrounded: CodexBackgroundCommandChange[] = []
    for (const key of this.byThread.get(threadId) ?? []) {
      const command = this.commands.get(key)
      if (!command) {
        continue
      }
      if (
        command.threadId === threadId &&
        (command.turnId === turnId || command.turnId === null) &&
        !command.backgrounded
      ) {
        command.backgrounded = true
        backgrounded.push(this.liveChange(command))
      }
    }
    this.rememberSettled(this.turnKey(threadId, turnId))
    return backgrounded
  }

  private liveChange(command: Command): Extract<CodexBackgroundCommandChange, { type: 'started' }> {
    const { threadId, turnId, backgrounded, task, processId } = command
    return {
      type: 'started',
      threadId,
      turnId,
      backgrounded,
      task,
      ...(processId !== undefined ? { processId } : {}),
      occurrence: new WeakRef(command.occurrence)
    }
  }

  /** The thread closed: Codex stops its processes first, so none of them can report an exit. */
  endThread(threadId: string): CodexBackgroundCommandChange[] {
    return [...(this.byThread.get(threadId) ?? [])].flatMap((key) => this.end(key) ?? [])
  }

  /** Its approval went unanswered until its turn ended, so its process never started. */
  endUnapproved(command: CodexAbandonedCommand): CodexBackgroundCommandChange | null {
    return this.end(JSON.stringify([command.threadId, command.itemId]))
  }

  tasks(
    coveredThreads?: ReadonlySet<string>,
    childLabel?: (threadId: string) => string | null
  ): AgentSessionBackgroundTask[] {
    return [...this.commands.values()]
      .filter((command) => command.backgrounded && !coveredThreads?.has(command.threadId))
      .map(({ threadId, task }) => {
        // Qualify orphaned command rows on read so labels arriving after the command still apply.
        const label = threadId === this.primaryThreadId ? null : childLabel?.(threadId)
        return label
          ? { ...task, description: codexChildCommandDescription(label, task.description) }
          : task
      })
  }

  /** [threadId, itemId] of every live command, as the relay's work markers key them. */
  openKeys(): string[][] {
    return [...this.commands.keys()].map((key): string[] => JSON.parse(key))
  }

  get holdsProcess(): boolean {
    return [...this.commands.values()].some((command) => command.processId !== undefined)
  }

  liveCommands(): CodexBackgroundCommandChange[] {
    return [...this.commands.values()].map((command) => this.liveChange(command))
  }

  liveness(): CodexCommandLiveness[] {
    return [...this.commands].map(([key, { threadId, backgrounded, processId }]) => {
      const [, itemId = ''] = JSON.parse(key) as string[]
      return {
        key,
        threadId,
        itemId,
        backgrounded,
        ...(processId !== undefined ? { processId } : {})
      }
    })
  }

  /** Codex no longer runs these: each ends as its exit would, and a replayed start can't revive it. */
  endGone(keys: readonly string[]): CodexBackgroundCommandChange[] {
    return keys.flatMap((key) => (this.commands.has(key) ? (this.end(key) ?? []) : []))
  }

  /** Only backgrounded commands have rows the user can stop. */
  backgroundProcesses(taskIds: readonly string[]): { threadId: string; processId: string }[] {
    const named = new Set(taskIds)
    return [...this.commands.values()].flatMap(({ threadId, backgrounded, task, processId }) =>
      backgrounded && processId !== undefined && named.has(task.id) ? [{ threadId, processId }] : []
    )
  }

  /** Live processes, including foreground tools that are absent from the strip. */
  threadCommands(threadId: string): CodexBackgroundCommandChange[] {
    return [...(this.byThread.get(threadId) ?? [])].flatMap((key) => {
      const command = this.commands.get(key)
      return command ? [this.liveChange(command)] : []
    })
  }

  clear(): CodexBackgroundCommandChange[] {
    const ended = [...this.commands.values()].map(
      ({ threadId, task, occurrence }): CodexBackgroundCommandChange => {
        endStructuredCommandOccurrence(occurrence)
        return { type: 'ended', threadId, taskId: task.id }
      }
    )
    this.commands.clear()
    this.byThread.clear()
    this.settled.clear()
    return ended
  }

  /** Retires the key so a replayed frame cannot start the command again. */
  private end(key: string): CodexBackgroundCommandChange | null {
    const existing = this.commands.get(key)
    if (existing) {
      endStructuredCommandOccurrence(existing.occurrence)
      this.commands.delete(key)
      const thread = this.byThread.get(existing.threadId)
      thread?.delete(key)
      if (thread?.size === 0) {
        this.byThread.delete(existing.threadId)
      }
    }
    this.rememberSettled(key)
    return existing
      ? { type: 'ended', threadId: existing.threadId, taskId: existing.task.id }
      : null
  }

  private turnKey(threadId: string, turnId: string): string {
    return JSON.stringify(['turn', threadId, turnId])
  }

  private rememberSettled(key: string): void {
    this.settled.add(key)
    if (this.settled.size > MAX_SETTLED_COMMANDS) {
      const oldest = this.settled.values().next().value
      if (oldest !== undefined) {
        this.settled.delete(oldest)
      }
    }
  }

  private parse(
    event: CodexBackgroundTaskEvent
  ): { key: string; command: Command; completed: boolean; exact: string | null } | null {
    if (event.method !== 'item/started' && event.method !== 'item/completed') {
      return null
    }
    // Track every process; a stdin write reaches one already tracked.
    const item = readCodexThreadItem(readRecord(event.params).item)
    if (item?.type !== 'commandExecution' || item.source === 'unifiedExecInteraction') {
      return null
    }
    const key = JSON.stringify([event.threadId, item.id])
    const completed = event.method === 'item/completed' || item.status !== 'inProgress'
    const description = boundCodexCommandDescription(readString(item, 'command') ?? '')
      .replace(/\s+/g, ' ')
      .trim()
    const turnId = readCodexTurnId(event.params)
    const processId = readString(item, 'processId') ?? undefined
    // Only a live persistent-exec start with its process proves the presentation it carries;
    // placeholders, approvals, interaction, imports and completion-only items never do.
    const raw = item.command
    const exact =
      !completed &&
      event.method === 'item/started' &&
      item.status === 'inProgress' &&
      codexCommandOutlivesTurn(item) &&
      processId !== undefined &&
      typeof raw === 'string'
        ? codexExactCommandDisplay(raw)
        : null
    const command: Command = {
      threadId: event.threadId,
      turnId,
      backgrounded: turnId !== null && this.settled.has(this.turnKey(event.threadId, turnId)),
      task: {
        id:
          event.threadId === this.primaryThreadId
            ? codexPrimaryCommandTaskId(item.id)
            : `codex-command:thread:${encodeURIComponent(event.threadId)}:${encodeURIComponent(item.id)}`,
        kind: 'command' as const,
        ...(description ? { description } : {})
      },
      ...(processId !== undefined ? { processId } : {}),
      // Replaced by the tracker only when it accepts this start.
      occurrence: createStructuredCommandOccurrence(null)
    }
    return { key, completed, command, exact }
  }
}
