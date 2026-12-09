import type { AcpItemOwnership } from './acp-item-ownership'
import { z } from 'zod'
import type { AgentJournalToolCallItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  boundToolInput,
  JOURNAL_RUNNING_PREVIEW_LIMITS,
  journalPayload,
  journalToolPayload
} from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { boundedPatch } from '../../native-chat/agent-session-timeline/provider-timeline-bounded-patch'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { nativeChatToolImageReadPath } from '../../../shared/native-chat/tools/native-chat-tool-viewed-images'
import {
  AcpToolBackgroundHandoff,
  type AcpToolBackgroundOptions
} from './acp-tool-background-handoff'
import { acpToolImagePaths } from './acp-tool-images'

const rawStreamsSchema = z.object({ stdout: z.string().optional(), stderr: z.string().optional() })
const rawExitCodeSchema = z.looseObject({ exitCode: z.number().int().safe() })

function outputText(update: ToolCallUpdate): string | undefined {
  const text = update.content?.flatMap((block) =>
    block.type === 'content' && block.content.type === 'text' ? [block.content.text] : []
  )
  if (text?.length) {
    return text.join('\n')
  }
  if (update.rawOutput === undefined) {
    return undefined
  }
  if (typeof update.rawOutput === 'string') {
    return update.rawOutput
  }
  const streams = rawStreamsSchema.safeParse(update.rawOutput)
  if (streams.success && (streams.data.stdout !== undefined || streams.data.stderr !== undefined)) {
    return [streams.data.stdout, streams.data.stderr]
      .filter((value) => value !== undefined)
      .join('\n')
  }
  return JSON.stringify(update.rawOutput) ?? ''
}

// A pending call is waiting to start, often on a person's approval.
type ToolSnapshot = {
  body: AgentJournalToolCallItem
  turn?: string
  pending?: true
  execute?: true
  startedAt?: number
}

// Keep partial-update context until completion or the owning turn ends.
export class AcpToolTimeline {
  private readonly tools = new Map<string, ToolSnapshot>()
  // Closing updates may omit fields; only their running journal copies are previews.
  private readonly whole = new Map<string, { input?: unknown; output?: string }>()
  /** Running calls whose start a cut replay lost; their saved rows keep what updates omit. */
  private readonly unseen = new Set<string>()
  readonly backgrounded = new AcpToolBackgroundHandoff()
  // Ownership remembers only the latest ended turn; late updates may name older calls.
  private readonly endedCalls = new BoundedMap<string, true>({ maxEntries: 512 })

  private storeImages = true

  constructor(private readonly owners: AcpItemOwnership) {}

  skipImageStore(): void {
    this.storeImages = false
  }

  /** Close running calls as launched; each continues as a background task. The call row reads
   *  completed because the call itself returned, and a settled call row cannot be revised; the
   *  task row carries the run's outcome. */
  background(
    turn: string,
    join: ProviderTimelineJoin,
    options?: AcpToolBackgroundOptions
  ): { events: ProviderTimelineEvent[]; tasks: AcpBackgroundTaskUpdate[] } {
    const events: ProviderTimelineEvent[] = []
    const tasks: AcpBackgroundTaskUpdate[] = []
    for (const [callId, snapshot] of this.tools) {
      if (
        snapshot.turn !== turn ||
        snapshot.pending ||
        (options?.executeOnly && !snapshot.execute) ||
        (options?.include && !options.include({ name: snapshot.body.name })) ||
        options?.excludeCallId === callId
      ) {
        continue
      }
      const input = this.whole.get(callId)?.input ?? snapshot.body.input
      this.tools.delete(callId)
      this.whole.delete(callId)
      const liveInTurn =
        options?.liveInTurn === true && (!options.liveExecuteOnly || snapshot.execute === true)
      const handoff = this.backgrounded.handoff(callId, snapshot.body, input, join, {
        turn: options?.ownerTurn ?? turn,
        liveInTurn,
        unverifiable: options?.unverifiable,
        startedAt: snapshot.startedAt ?? options?.at,
        at: options?.at
      })
      events.push(handoff.event)
      tasks.push(handoff.task)
    }
    return { events, tasks }
  }

  /** A task an earlier app made of a call, still running: the call's updates report it again. */
  restateBackgrounded = (task: { taskId: string; parentToolUseId?: string }): void =>
    this.backgrounded.restate(task)

  /** The call with its whole input; a running journal copy holds only a preview. */
  wholeCall(toolCallId: string, body: AgentJournalToolCallItem): AgentJournalToolCallItem {
    const input = this.whole.get(toolCallId)?.input
    return input === undefined ? body : { ...body, input }
  }

  /** Orca inferred this task from a call that continued past its foreground wait. */
  backgrounds = (toolCallId: string): boolean => this.backgrounded.has(toolCallId)

  /** Tasks inferred at turn end (or demoted once idle) stay out of live child work. */
  hidesBackgroundTaskFromChildWork = (taskId: string): boolean =>
    this.backgrounded.hidesFromChildWork(taskId)

  /** Settle in-turn background tasks that did not report before an abnormal or cancelled turn end. */
  settleInTurnBackgrounded = (
    turn: string,
    state: 'idle' | 'unverifiable',
    at: number
  ): AcpBackgroundTaskUpdate[] => this.backgrounded.settleInTurn(turn, state, at)

  /** Keep live-dock ownership for in-turn tasks when a turn yields directly to a concurrent steer. */
  transferInTurnBackgrounded = (fromTurn: string, toTurn: string): void =>
    this.backgrounded.transferInTurn(fromTurn, toTurn)

  /** Remove live-dock visibility for in-turn tasks still running when a normal turn ends. */
  demoteInTurnBackgrounded = (turn: string): string[] => this.backgrounded.demoteInTurn(turn)

  /** The call belongs to a turn that already ended. */
  ended(toolCallId: string): boolean {
    return (
      this.backgrounded.has(toolCallId) ||
      this.endedCalls.has(toolCallId) ||
      this.turn(toolCallId) !== undefined
    )
  }

  /** A backgrounded call's later updates report its task instead of the closed call. */
  backgroundTask(
    raw: ToolCallUpdate,
    dialect: AcpDialect,
    at: number
  ): AcpBackgroundTaskUpdate | undefined {
    return this.backgrounded.update(raw, dialect, at, outputText)
  }

  join(toolCallId: string): ProviderTimelineJoin {
    const turn = this.turn(toolCallId)
    return { ...(turn === undefined ? {} : { turn }), scopeItems: [`tool:${toolCallId}`] }
  }

  translate(
    raw: ToolCallUpdate,
    dialect: AcpDialect,
    join: ProviderTimelineJoin,
    at?: number
  ): ProviderTimelineEvent[] {
    join = { ...join, ...this.join(raw.toolCallId), ...(join.turn ? { turn: join.turn } : {}) }
    const turn = join.turn
    // Thread-scoped calls have no owning turn to end them, so they keep context until completion.
    const retain =
      turn === undefined
        ? join.scope === undefined || join.scope.kind === 'thread'
        : this.owners.isLive(turn)
    const update = dialect.normalizeToolUpdate?.(raw) ?? raw
    const previous = this.tools.get(update.toolCallId)
    const held = this.whole.get(update.toolCallId)
    const input = update.rawInput === undefined ? held?.input : update.rawInput
    const suppliedOutput = outputText(update)
    const output = suppliedOutput ?? held?.output
    const exitCode = rawExitCodeSchema.safeParse(update.rawOutput).data?.exitCode
    const state =
      update.status === 'completed'
        ? 'completed'
        : update.status === 'failed'
          ? 'failed'
          : update.status === 'pending' || update.status === 'in_progress'
            ? 'running'
            : (previous?.body.state ?? 'running')
    if (state === 'running' && retain) {
      this.whole.set(update.toolCallId, { input, output })
    } else {
      this.whole.delete(update.toolCallId)
    }
    const body: AgentJournalToolCallItem = {
      kind: 'tool-call',
      callId: update.toolCallId,
      name:
        dialect.toolName?.(update) ??
        update.name ??
        previous?.body.name ??
        update.title ??
        update.kind ??
        'tool',
      input:
        input === undefined
          ? (previous?.body.input ?? null)
          : state === 'running'
            ? update.rawInput === undefined && previous
              ? previous.body.input
              : boundToolInput(input, JOURNAL_RUNNING_PREVIEW_LIMITS)
            : input,
      state,
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(output === undefined
        ? previous?.body.output
          ? { output: previous.body.output }
          : {}
        : {
            output:
              state === 'running' && suppliedOutput === undefined && previous?.body.output
                ? previous.body.output
                : journalToolPayload(output, state === 'running')
          })
    }
    // Content replaces the call's snapshot; an update without it keeps the images it had.
    // A read's file already previews by its path.
    const imagePaths =
      update.content == null
        ? previous?.body.outputImagePaths
        : this.storeImages && nativeChatToolImageReadPath(body) === null
          ? acpToolImagePaths(update.content)
          : undefined
    if (imagePaths?.length) {
      body.outputImagePaths = imagePaths
    }
    if (turn !== undefined) {
      this.owners.remember(`tool:${update.toolCallId}`, turn)
    }
    const pending = update.status === 'pending' || (update.status == null && previous?.pending)
    const execute = previous?.execute || raw.kind === 'execute' || update.kind === 'execute'
    const startedAt = pending ? undefined : (previous?.startedAt ?? at)
    const snapshot: ToolSnapshot = {
      body,
      ...(turn === undefined ? {} : { turn }),
      // Status-less partial updates keep the call's approval wait.
      ...(pending ? { pending: true as const } : {}),
      ...(execute ? { execute: true as const } : {}),
      ...(startedAt === undefined ? {} : { startedAt })
    }
    if (state === 'running' && retain) {
      this.tools.set(update.toolCallId, snapshot)
    } else {
      this.tools.delete(update.toolCallId)
    }
    // A call this run never saw start (a cut replay; its row is saved): every update keeps that row.
    if (!previous && 'sessionUpdate' in raw && raw.sessionUpdate === 'tool_call_update') {
      this.unseen.add(update.toolCallId)
    }
    const unseen = this.unseen.has(update.toolCallId)
    if (state !== 'running') {
      this.unseen.delete(update.toolCallId)
    }
    const events: ProviderTimelineEvent[] = [
      {
        type: state === 'running' ? (previous ? 'item.update' : 'item.open') : 'item.close',
        item: `tool:${update.toolCallId}`,
        body,
        join,
        ...(unseen ? { keepsSavedCall: true as const } : {})
      }
    ]
    for (const content of update.content ?? []) {
      if (content.type === 'diff') {
        events.push({
          type: 'item.update',
          item: `diff:${JSON.stringify([update.toolCallId, content.path])}`,
          body: {
            kind: 'diff',
            path: content.path,
            patch: journalPayload(
              boundedPatch(
                content.path,
                content.oldText ?? (dialect.diffNullOldTextIsNewFile ? null : ''),
                content.newText
              )
            )
          },
          join
        })
      } else if (
        content.type === 'terminal' ||
        (content.content.type !== 'text' && content.content.type !== 'image')
      ) {
        events.push({
          type: 'provider.frame',
          frameKind: `tool-content:${content.type}`,
          payload: content,
          join
        })
      }
    }
    return events
  }

  callState = (toolCallId: string): Pick<ToolSnapshot, 'pending' | 'execute'> | undefined =>
    this.tools.get(toolCallId)

  running = (turn: string): boolean =>
    Array.from(this.tools.values()).some((snapshot) => snapshot.turn === turn)

  runningIds(turn: string): string[] {
    return [...this.tools].filter(([, snapshot]) => snapshot.turn === turn).map(([id]) => id)
  }

  turn(toolCallId: string): string | undefined {
    return this.tools.get(toolCallId)?.turn ?? this.owners.get(`tool:${toolCallId}`)?.turn
  }

  end(turn: string): void {
    for (const key of this.owners.keys(turn)) {
      if (key.startsWith('tool:')) {
        this.tools.delete(key.slice(5))
        this.whole.delete(key.slice(5))
        this.unseen.delete(key.slice(5))
        this.endedCalls.set(key.slice(5), true)
      }
    }
  }

  dispose(): void {
    this.tools.clear()
    this.whole.clear()
    this.unseen.clear()
    this.backgrounded.clear()
    this.endedCalls.clear()
  }
}
