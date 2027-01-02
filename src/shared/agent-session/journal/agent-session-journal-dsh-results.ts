import { spelledProviderTimelineItemKey } from './provider-timeline-item-key'
import type { AgentJournalItemIdentity } from './agent-session-journal-identity'
import { parseAgentJournalItemKey } from './agent-session-journal-item-key'
import { dshTodoInput, isDshTodoWriteName } from './agent-session-journal-task-list'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalToolCallItem
} from './agent-session-journal-types'

type Row =
  | AgentJournalRenderItem
  | { identity: AgentJournalItemIdentity; body: AgentJournalItemBody }

function toolResult(body: AgentJournalItemBody) {
  const result = body.kind === 'message' && body.role === 'tool' ? body.blocks[0] : undefined
  return result?.type === 'tool-result' ? result : undefined
}

function isAcpTool(id: AgentJournalItemIdentity | null) {
  const key = id?.provider === 'legacy' ? spelledProviderTimelineItemKey(id.recordId) : null
  return key?.startsWith('tool%3A')
}

export function needsDshResultPairing({ itemId, body, turnScope }: AgentJournalRenderItem) {
  if (turnScope?.kind === 'turn' || !itemId.startsWith('legacy:dsh:')) {
    return false
  }
  if (body.kind !== 'tool-call') {
    return !!toolResult(body)?.isError
  }
  return body.dshPrecedingCalls === undefined
    ? body.state !== 'running' && !body.output && !isAcpTool(parseAgentJournalItemKey(itemId))
    : body.dshPrecedingCalls > 0 || body.state === 'failed'
}

// Count before the import retains just its newest rows. Never retain an evicted tool payload.
export function trackDshImportOrder(limit: number) {
  const open = new Map<string, number>()
  let used = 0
  let saturated = false
  return (body: AgentJournalItemBody): void => {
    const id = body.kind === 'tool-call' ? body.callId : toolResult(body)?.callId
    if (!id) {
      return
    }
    const depth = open.get(id) ?? 0
    // Charge the UTF-16 key and an entry allowance even for tiny IDs.
    const cost = id.length * 2 + 64
    if (body.kind === 'tool-call') {
      if (depth === 0) {
        if (saturated || used + cost > limit) {
          // Unknown IDs must use the retained suffix, as in older imports.
          saturated = true
          return
        }
        used += cost
      }
      body.dshPrecedingCalls = depth
      open.set(id, depth + 1)
    } else if (depth > 1) {
      open.set(id, depth - 1)
    } else if (open.delete(id)) {
      used -= cost
    }
  }
}

type CallGroup<T> = {
  scoped: boolean
  preceding: number
  results: { index: number; failed: boolean }[]
  calls: { task?: T; index: number; answered: number; depth?: number }[]
}

/** Calls and results of one imported call ID share a group; null for rows that need no pairing. */
function dshCallGroupKey(item: Row, callId: string): string | null {
  const identity = 'identity' in item ? item.identity : parseAgentJournalItemKey(item.itemId)
  if (!identity || identity.provider !== 'legacy' || identity.agent !== 'dsh') {
    return null
  }
  const { body } = item
  // ACP settles the call itself, even when its ID reuses an unanswered import.
  if (body.kind === 'tool-call' && body.dshPrecedingCalls === undefined && isAcpTool(identity)) {
    return null
  }
  return JSON.stringify([identity.sessionId, callId])
}

function addCall<T extends Row>(
  group: CallGroup<T>,
  item: T,
  body: AgentJournalToolCallItem,
  index: number
): void {
  group.scoped ||= body.dshPrecedingCalls !== undefined && /^dsh:\d+:\d+:/.test(body.callId ?? '')
  const slot = group.calls.length
  const answered = group.results.length
  if (body.dshPrecedingCalls) {
    group.preceding = Math.max(group.preceding, answered + body.dshPrecedingCalls - slot)
  }
  group.calls.push({
    task: isDshTodoWriteName(body.name) ? item : undefined,
    index,
    answered,
    depth: body.dshPrecedingCalls
  })
}

function addResult<T>(group: CallGroup<T>, index: number, failed: boolean): void {
  group.results.push({ index, failed })
  // In an older retained suffix, surplus results reveal missing earlier calls.
  group.preceding = Math.max(group.preceding, group.results.length - group.calls.length)
}

/** The task's body once its result is known to have failed or to follow earlier calls, else null. */
function settledTaskBody(
  body: AgentJournalToolCallItem,
  failed: boolean | undefined,
  isLost: boolean,
  inferredDepth: number
): AgentJournalToolCallItem | null {
  if (failed || (isLost && (body.taskInputShortened || dshTodoInput(body.input)))) {
    return { ...body, state: 'failed' }
  }
  return failed === false && inferredDepth > 0
    ? { ...body, dshPrecedingCalls: inferredDepth }
    : null
}

type ReportTask<T> = (item: T, body: AgentJournalToolCallItem, index: number) => void
type PairCall = (call: number, result?: number) => void

function pairGroupWithoutTasks<T>(
  { calls, results, preceding }: CallGroup<T>,
  pair: PairCall | undefined
): void {
  for (let i = Math.max(0, results.length - preceding); pair && i < calls.length; i++) {
    pair(calls[i]!.index)
  }
}

// Raw IDs can span steps. Only attach a result if every valid ordering pairs it here.
function settleTaskGroup<T extends Row>(
  { calls, results, preceding, scoped }: CallGroup<T>,
  completeImport: boolean,
  report: ReportTask<T>,
  pair: PairCall | undefined
): void {
  let needed = scoped ? preceding + calls.length : results.length
  let lastSuccess = needed < preceding + calls.length ? results.length - 1 : -1
  for (let slot = calls.length - 1; slot >= 0; slot--) {
    const { task, index, answered, depth } = calls[slot]!
    const position = depth === undefined ? preceding + slot : answered + depth
    const result = needed > position ? results[position] : undefined
    needed = Math.max(answered, needed - 1)
    while (lastSuccess >= 0 && (lastSuccess > position || results[lastSuccess]!.failed)) {
      lastSuccess--
    }
    if (task && task.body.kind === 'tool-call' && task.body.state !== 'failed') {
      const failed = result?.failed
      const isLost = completeImport && failed === undefined && lastSuccess < needed
      const inferredDepth = completeImport && depth === undefined ? position - answered : 0
      const settled = settledTaskBody(task.body, failed, isLost, inferredDepth)
      if (settled) {
        report(task, settled, index)
      }
    }
    if (pair && (!result || preceding || calls.length > 1)) {
      pair(index, result?.index)
    }
  }
}

// A retained suffix can start after a same-ID call, leaving its result ahead of this task's.
export function trackDshTasks<T extends Row>(report: ReportTask<T>) {
  const groups = new Map<string, CallGroup<T>>()
  function observe(item: T, index: number): void {
    const { body } = item
    const result = toolResult(body)
    const callId = body.kind === 'tool-call' ? body.callId : result?.callId
    const key = callId ? dshCallGroupKey(item, callId) : null
    if (key === null) {
      return
    }
    let group = groups.get(key)
    if (!group) {
      group = { scoped: false, preceding: 0, results: [], calls: [] }
      groups.set(key, group)
    }
    if (body.kind === 'tool-call') {
      addCall(group, item, body, index)
    } else {
      addResult(group, index, result?.isError === true)
    }
  }
  function finish(completeImport = false, pair?: PairCall): void {
    for (const group of groups.values()) {
      if (group.calls.some(({ task }) => task)) {
        settleTaskGroup(group, completeImport, report, pair)
      } else {
        pairGroupWithoutTasks(group, pair)
      }
    }
  }
  return { observe, finish }
}

export function reconcileDshTaskFailures<T extends Row>(items: T[]): void {
  const tracker = trackDshTasks<T>((item, body, index) => {
    items[index] = { ...item, body }
  })
  items.forEach(tracker.observe)
  tracker.finish(items[0] && 'identity' in items[0], (index, matching) => {
    // Keep an overlapping pair together across handoff trimming and prose-separated tool groups.
    const call = items[index]!
    if (!('itemId' in call) || call.body.kind !== 'tool-call') {
      return
    }
    const callId = call.itemId
    const { dshPrecedingCalls: _depth, ...body } = call.body
    items[index] = { ...call, body: { ...body, callId } }
    if (matching === undefined) {
      return
    }
    const item = items[matching]!
    const result = toolResult(item.body)
    if (item.body.kind === 'message' && result) {
      items[matching] = {
        ...item,
        body: { ...item.body, blocks: [{ ...result, callId }, ...item.body.blocks.slice(1)] }
      }
    }
  })
}
