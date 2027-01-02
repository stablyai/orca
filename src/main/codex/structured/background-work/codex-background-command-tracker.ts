import type { AgentSessionBackgroundTask } from '#shared/agent-session/background-tasks/agent-session-background-task-wire'
import {
  boundCodexCommandDescription,
  codexChildCommandDescription
} from '#shared/agent-hook-listener/providers/codex/codex-child-command-description'
import type { CodexBackgroundTaskEvent } from './codex-background-task-frames'
import type { CodexBackgroundTerminal } from './codex-background-terminals'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import type { CodexAbandonedCommand } from '../prompts/codex-prompt-registry'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { codexPrimaryCommandTaskId } from '#shared/agent-session/view/structured-session-foreground-commands'
import { codexCommandOutlivesTurn } from '../items/codex-command-lifecycle'
import { codexExactCommandDisplay } from './codex-command-exact-display'
import {
  createStructuredCommandOccurrence,
  endStructuredCommandOccurrence,
  type StructuredCommandOccurrence
} from '../../../native-chat/agent-session-wire/command-details/structured-command-occurrence'

const MAX_SETTLED_COMMANDS = 128
const NO_UNPROVEN: ReadonlyMap<string, readonly string[]> = new Map()

type Command = {
  threadId: string
  itemId: string
  turnId: string | null
  backgrounded: boolean
  task: AgentSessionBackgroundTask
  /** Codex's id for the command's process, which a background-terminal stop names. */
  processId?: string
  /** A start with a process ID, or a listing, proves a process ran, so an unlisted one has ended. */
  ranProcess: boolean
  /** Another turn started a command under this ID, so a listing by item may name that one's process. */
  idReused?: boolean
  /** This accepted start; every restatement of the command carries the same one. */
  occurrence: StructuredCommandOccurrence
}

export type CodexListedBackgroundTerminals = {
  itemIds: ReadonlySet<string>
  processIds: ReadonlySet<string>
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
  | { type: 'ended'; threadId: string; itemId: string; taskId: string }

function commandDescription(text: string | null | undefined): string {
  return boundCodexCommandDescription(text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

export class CodexBackgroundCommandTracker {
  private readonly commands = new Map<string, Command>()
  private readonly byThread = new Map<string, Set<string>>()
  private readonly settled = new Set<string>()
  /** Commands that outlived their turn, which only Codex's terminal list proves live. A start
   *  without a process that arrives after its turn ended is never marked: it can be a yielded
   *  code-mode cell's approval still pending, which no list names yet. */
  private readonly unproven = new Set<string>()

  /** The newest item the chat's own thread started. */
  private lastStep: { turnId: string | null; commandId: string | undefined } | undefined

  constructor(private readonly primaryThreadId: string) {}

  observe(event: CodexBackgroundTaskEvent): CodexBackgroundCommandChange | null {
    this.noteStep(event)
    const parsed = this.parse(event)
    if (!parsed || this.settled.has(parsed.key)) {
      return null
    }
    const { key, command, completed } = parsed
    if (completed) {
      return this.end(key)
    }
    // A duplicate start leaves the first occurrence and its text untouched.
    const existing = this.commands.get(key)
    if (existing) {
      existing.idReused ||= command.turnId !== existing.turnId
      return null
    }
    command.occurrence = createStructuredCommandOccurrence(parsed.exact)
    this.commands.set(key, command)
    const thread = this.byThread.get(command.threadId) ?? new Set<string>()
    thread.add(key)
    this.byThread.set(command.threadId, thread)
    return this.liveChange(command)
  }

  /** A surviving process becomes background work when the turn that launched it ends. Codex can drop
   *  its exit at any later time, so each primary turn end asks about every such process again. */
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
        this.unproven.add(key)
        backgrounded.push(this.liveChange(command))
      }
    }
    if (threadId === this.primaryThreadId) {
      this.markBackgroundedProcessesUnproven()
    }
    this.rememberSettled(this.turnKey(threadId, turnId))
    return backgrounded
  }

  /** Re-marks surviving backgrounded processes so a later list check can settle silent exits. */
  markBackgroundedProcessesUnproven(): void {
    for (const [key, command] of this.commands) {
      if (command.backgrounded && command.ranProcess) {
        this.unproven.add(key)
      }
    }
  }

  /** Item IDs of the unproven commands, by thread; each is handed out once until marked again. */
  takeUnproven(): ReadonlyMap<string, readonly string[]> {
    if (this.unproven.size === 0) {
      return NO_UNPROVEN
    }
    const byThread = new Map<string, string[]>()
    for (const key of this.unproven) {
      const command = this.commands.get(key)
      if (command) {
        const itemIds = byThread.get(command.threadId) ?? []
        itemIds.push(command.itemId)
        byThread.set(command.threadId, itemIds)
      }
    }
    this.unproven.clear()
    return byThread
  }

  markUnproven(threadId: string, itemIds: readonly string[]): void {
    for (const itemId of itemIds) {
      const key = this.commandKey(threadId, itemId)
      if (this.commands.has(key)) {
        this.unproven.add(key)
      }
    }
  }

  /** Only the items the list was asked about; a command backgrounded since then is unchecked. */
  endUnlisted(
    threadId: string,
    itemIds: readonly string[],
    listed: CodexListedBackgroundTerminals
  ): Extract<CodexBackgroundCommandChange, { type: 'ended' }>[] {
    // An older Codex lists terminals without their items, so any of them may be the command.
    const unnamed = listed.itemIds.size < listed.processIds.size
    return itemIds.flatMap((itemId) => {
      const key = this.commandKey(threadId, itemId)
      const command = this.commands.get(key)
      if (!command) {
        return []
      }
      const alive =
        command.processId !== undefined
          ? listed.processIds.has(command.processId)
          : unnamed || listed.itemIds.has(itemId)
      command.ranProcess ||= listed.itemIds.has(itemId)
      return alive ? [] : (this.end(key) ?? [])
    })
  }

  /** An approved or reattached command's start names no process, which its Stop needs. */
  adoptListed(terminals: readonly CodexBackgroundTerminal[]): CodexBackgroundCommandChange[] {
    return terminals.flatMap(({ threadId, itemId, processId, command: text }) => {
      const command =
        itemId === undefined ? undefined : this.commands.get(this.commandKey(threadId, itemId))
      if (!command || command.processId !== undefined || command.idReused) {
        return []
      }
      command.processId = processId
      command.ranProcess = true
      const description = command.task.description ?? commandDescription(text)
      command.task = { ...command.task, ...(description ? { description } : {}) }
      return [this.liveChange(command)]
    })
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
    return this.end(this.commandKey(command.threadId, command.itemId))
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

  /** Only backgrounded commands have rows the user can stop. */
  backgroundProcesses(taskIds: readonly string[]): { threadId: string; processId: string }[] {
    const named = new Set(taskIds)
    return [...this.commands.values()].flatMap(({ threadId, backgrounded, task, processId }) =>
      backgrounded && processId !== undefined && named.has(task.id) ? [{ threadId, processId }] : []
    )
  }

  /** The command `turnId` of the chat's own thread waits on: the last thing that turn started. Any
   *  later step proves it moved on, and Codex reports no wait on an earlier command, so that one is
   *  spared. A subagent's command never counts. An approved one may not know its process yet. */
  awaitedCommand(turnId: string): Pick<Command, 'threadId' | 'itemId' | 'processId'> | undefined {
    const step = this.lastStep
    if (step?.turnId !== turnId || step.commandId === undefined) {
      return undefined
    }
    const command = this.commands.get(this.commandKey(this.primaryThreadId, step.commandId))
    // A reused item ID keeps the earlier turn's command, which this turn does not wait on.
    return command?.turnId === turnId && !command.idReused ? command : undefined
  }

  private noteStep(event: CodexBackgroundTaskEvent): void {
    if (event.method !== 'item/started' || event.threadId !== this.primaryThreadId) {
      return
    }
    const item = readCodexThreadItem(readRecord(event.params).item)
    // The person's own message is no step of the agent.
    if (item?.type !== 'userMessage') {
      this.lastStep = {
        turnId: readCodexTurnId(event.params),
        commandId: item?.type === 'commandExecution' ? item.id : undefined
      }
    }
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
      ({ threadId, itemId, task, occurrence }): CodexBackgroundCommandChange => {
        endStructuredCommandOccurrence(occurrence)
        return { type: 'ended', threadId, itemId, taskId: task.id }
      }
    )
    this.commands.clear()
    this.byThread.clear()
    this.settled.clear()
    this.unproven.clear()
    return ended
  }

  /** Retires the key so a replayed frame cannot start the command again. */
  private end(key: string): Extract<CodexBackgroundCommandChange, { type: 'ended' }> | null {
    const existing = this.commands.get(key)
    if (existing) {
      endStructuredCommandOccurrence(existing.occurrence)
      this.commands.delete(key)
      this.unproven.delete(key)
      const thread = this.byThread.get(existing.threadId)
      thread?.delete(key)
      if (thread?.size === 0) {
        this.byThread.delete(existing.threadId)
      }
    }
    this.rememberSettled(key)
    return existing
      ? {
          type: 'ended',
          threadId: existing.threadId,
          itemId: existing.itemId,
          taskId: existing.task.id
        }
      : null
  }

  private commandKey(threadId: string, itemId: string): string {
    return JSON.stringify([threadId, itemId])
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
    const key = this.commandKey(event.threadId, item.id)
    const completed = event.method === 'item/completed' || item.status !== 'inProgress'
    const description = commandDescription(readString(item, 'command'))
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
      itemId: item.id,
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
      ranProcess: processId !== undefined,
      // Replaced by the tracker only when it accepts this start.
      occurrence: createStructuredCommandOccurrence(null)
    }
    return { key, completed, command, exact }
  }
}
