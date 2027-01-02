import type { AcpItemOwnership } from './acp-item-ownership'
import { z } from 'zod'
import type { AgentJournalToolCallItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  ProviderTimelineEvent,
  ProviderTimelineJoin
} from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { BoundedMap } from '#shared/collections/bounded-map'
import type { AcpBackgroundTaskUpdate, AcpDialect } from '../acp-dialects/acp-dialect'
import { resourceText } from '../acp-dialects/acp-update-normalization-dialect'
import type { ToolCallUpdate } from '../generated/acp-protocol.generated'
import { nativeChatToolSavedImages } from '#shared/native-chat/tools/native-chat-tool-viewed-images'
import {
  AcpToolBackgroundHandoff,
  type AcpToolBackgroundOptions
} from './acp-tool-background-handoff'
import {
  toolCallExitCode,
  toolCallInput,
  toolCallOutput,
  toolCallState,
  type ToolSnapshot
} from './acp-tool-call-body'
import { toolCompanionEvents } from './acp-tool-companion-events'
import { acpToolImagePaths } from './acp-tool-images'

const rawStreamsSchema = z.object({ stdout: z.string().optional(), stderr: z.string().optional() })

/** The text, links and embedded resources of a call's content, in the agent's order. */
function contentText(update: ToolCallUpdate, joinAdjacentText = false): string | undefined {
  if (!update.content?.length) {
    return undefined
  }
  const parts: string[] = []
  let prevWasText = false
  for (const block of update.content) {
    if (block.type === 'content' && block.content.type === 'text') {
      if (joinAdjacentText && prevWasText) {
        parts[parts.length - 1] += block.content.text
      } else {
        parts.push(block.content.text)
      }
      prevWasText = true
      continue
    }
    prevWasText = false
    if (block.type === 'content') {
      const resource = resourceText(block.content)
      if (resource !== undefined) {
        parts.push(resource)
      }
    }
  }
  return parts.length ? parts.join('\n') : undefined
}

const hasTextBlock = (update: ToolCallUpdate): boolean =>
  update.content?.some((block) => block.type === 'content' && block.content.type === 'text') ??
  false

function outputText(update: ToolCallUpdate, joinAdjacentText = false): string | undefined {
  if (hasTextBlock(update)) {
    return contentText(update, joinAdjacentText)
  }
  // An agent with nothing to report may send null rather than leave the field out.
  if (update.rawOutput == null) {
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

/** Linked resources stand in only for a call with no other output. */
const outputOrResources = (output: string | undefined, resources: string | undefined) =>
  output || (resources ?? output)

// Keep partial-update context until completion or the owning turn ends.
export class AcpToolTimeline {
  private readonly tools = new Map<string, ToolSnapshot>()
  // Closing updates may omit fields; only their running journal copies are previews.
  private readonly whole = new Map<
    string,
    { input?: unknown; output?: string; resources?: string }
  >()
  /** Running calls whose start a cut replay lost; their saved rows keep what updates omit. */
  private readonly unseen = new Set<string>()
  readonly backgrounded = new AcpToolBackgroundHandoff()
  // Ownership remembers only the latest ended turn; late updates may name older calls.
  private readonly endedCalls = new BoundedMap<string, true>({ maxEntries: 512 })
  /** Maps toolCallId -> recognized subagent id so partial updates omitting _meta still close it. */
  private readonly subagentIds = new BoundedMap<string, string>({ maxEntries: 256 })

  private storeImages = true

  constructor(private readonly owners: AcpItemOwnership) {}

  skipImageStore(): void {
    this.storeImages = false
  }

  /** Whether a running call is still awaiting approval across status-less partial updates. */
  isPending(toolCallId: string): boolean {
    return this.tools.get(toolCallId)?.pending === true
  }

  rememberSubagentId(toolCallId: string, subagentId: string): void {
    this.subagentIds.set(toolCallId, subagentId)
  }

  subagentId(toolCallId: string): string | undefined {
    return this.subagentIds.get(toolCallId)
  }

  forgetSubagentId(toolCallId: string): void {
    this.subagentIds.delete(toolCallId)
  }

  /** Close running calls as launched; each that `detaches` continues as a background task.
   *  The call row reads completed because the call itself returned, and a settled call row cannot
   *  be revised; the task row carries the run's outcome. */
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
        (options?.include &&
          !options.include({ name: snapshot.body.name, execute: snapshot.execute }))
      ) {
        continue
      }
      const input = this.whole.get(callId)?.input ?? snapshot.body.input
      this.tools.delete(callId)
      this.whole.delete(callId)
      events.push({
        type: 'item.close',
        item: `tool:${callId}`,
        body: { ...snapshot.body, input, state: 'completed' },
        join: { ...join, scopeItems: [`tool:${callId}`] }
      })
      if (options?.detaches?.({ name: snapshot.body.name }) === false) {
        continue
      }
      const liveInTurn =
        options?.liveInTurn === true && (!options.liveExecuteOnly || snapshot.execute === true)
      tasks.push(
        this.backgrounded.handoff(callId, snapshot.body, input, {
          turn: options?.ownerTurn ?? turn,
          liveInTurn,
          unverifiable: options?.unverifiable,
          startedAt: snapshot.startedAt ?? options?.at,
          at: options?.at
        })
      )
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
    at: number,
    isKnownTask?: (taskId: string) => boolean
  ): AcpBackgroundTaskUpdate | undefined {
    const readOutput = (update: ToolCallUpdate) => {
      const joinAdjacentText = this.subagentIds.has(update.toolCallId)
      return outputOrResources(
        outputText(update, joinAdjacentText),
        contentText(update, joinAdjacentText)
      )
    }
    return this.backgrounded.update(raw, dialect, at, readOutput, isKnownTask)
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
    const input = update.rawInput ?? held?.input
    const state = toolCallState(update.status, previous)
    const name =
      dialect.toolName?.(update) ??
      update.name ??
      previous?.body.name ??
      update.title ??
      update.kind ??
      'tool'
    const pending = update.status === 'pending' || (update.status == null && previous?.pending)
    const rememberedSubagentId = this.subagentIds.get(update.toolCallId)
    const isSubagent =
      rememberedSubagentId !== undefined ||
      (dialect.toolSubagents?.(
        update,
        { kind: 'tool-call', callId: update.toolCallId, name, input: input ?? null, state },
        { pending, rememberedSubagentId }
      ).length ?? 0) > 0
    const suppliedOutput = outputText(update, isSubagent)
    const output = suppliedOutput ?? held?.output
    const suppliedResources = hasTextBlock(update) ? undefined : contentText(update, isSubagent)
    const resources = suppliedResources ?? held?.resources
    if (state === 'running' && retain) {
      this.whole.set(update.toolCallId, { input, output, resources })
    } else {
      this.whole.delete(update.toolCallId)
    }
    const body: AgentJournalToolCallItem = {
      kind: 'tool-call',
      callId: update.toolCallId,
      name,
      input: toolCallInput(input, update.rawInput != null, state, previous),
      state,
      ...toolCallExitCode(update.rawOutput),
      ...toolCallOutput(
        outputOrResources(output, resources),
        suppliedOutput !== undefined || suppliedResources !== undefined,
        state,
        previous
      )
    }
    // Content replaces the call's snapshot; an update without it keeps the images it had.
    // A read's image is saved too: its file may be on the agent's own machine, or deleted later.
    const imagePaths =
      update.content == null
        ? (previous?.body.readImagePaths ?? previous?.body.outputImagePaths)
        : this.storeImages
          ? acpToolImagePaths(update.content)
          : undefined
    Object.assign(body, nativeChatToolSavedImages(body, imagePaths))
    if (turn !== undefined) {
      this.owners.remember(`tool:${update.toolCallId}`, turn)
    }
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
    const isUpdate = raw.sessionUpdate === 'tool_call_update'
    // A call this run never saw start (a cut replay; its row is saved): every update keeps that row.
    if (!previous && isUpdate) {
      this.unseen.add(update.toolCallId)
    }
    const unseen = this.unseen.has(update.toolCallId)
    if (state !== 'running') {
      this.unseen.delete(update.toolCallId)
    }
    const keepsOpenText =
      isUpdate &&
      previous !== undefined &&
      !previous.pending &&
      !unseen &&
      !pending &&
      state === 'running'
    return [
      {
        type: state === 'running' ? (previous ? 'item.update' : 'item.open') : 'item.close',
        item: `tool:${update.toolCallId}`,
        body,
        join,
        ...(keepsOpenText ? { keepsOpenText } : {}),
        ...(unseen ? { keepsSavedCall: true as const } : {})
      },
      ...toolCompanionEvents(update, body, dialect, join, keepsOpenText)
    ]
  }

  callState = (
    toolCallId: string
  ): Pick<ToolSnapshot, 'body' | 'pending' | 'execute'> | undefined => this.tools.get(toolCallId)

  running(turn: string): boolean {
    for (const snapshot of this.tools.values()) {
      if (snapshot.turn === turn) {
        return true
      }
    }
    return false
  }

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
    this.backgrounded.endTurn()
  }

  dispose(): void {
    this.tools.clear()
    this.whole.clear()
    this.unseen.clear()
    this.backgrounded.clear()
    this.endedCalls.clear()
    this.subagentIds.clear()
  }
}
