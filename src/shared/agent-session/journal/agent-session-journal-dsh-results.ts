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

// A retained suffix can start after a same-ID call, leaving its result ahead of this task's.
export function trackDshTasks<T extends Row>(
  report: (item: T, body: AgentJournalToolCallItem, index: number) => void
) {
  const groups = new Map<string, CallGroup<T>>()
  function observe(item: T, index: number): void {
    const { body } = item
    const result = toolResult(body)
    const callId = body.kind === 'tool-call' ? body.callId : result?.callId
    const identity =
      callId && ('identity' in item ? item.identity : parseAgentJournalItemKey(item.itemId))
    if (!callId || !identity || identity.provider !== 'legacy' || identity.agent !== 'dsh') {
      return
    }
    // ACP settles the call itself, even when its ID reuses an unanswered import.
    if (body.kind === 'tool-call' && body.dshPrecedingCalls === undefined && isAcpTool(identity)) {
      return
    }
    const key = JSON.stringify([identity.sessionId, callId])
    let group = groups.get(key)
    if (!group) {
      group = { scoped: false, preceding: 0, results: [], calls: [] }
      groups.set(key, group)
    }
    if (body.kind === 'tool-call') {
      group.scoped ||= body.dshPrecedingCalls !== undefined && /^dsh:\d+:\d+:/.test(callId)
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
    } else {
      group.results.push({ index, failed: result?.isError === true })
      // In an older retained suffix, surplus results reveal missing earlier calls.
      group.preceding = Math.max(group.preceding, group.results.length - group.calls.length)
    }
  }
  function finish(completeImport = false, pair?: (call: number, result?: number) => void): void {
    for (const { calls, results, preceding, scoped } of groups.values()) {
      if (!calls.some(({ task }) => task)) {
        for (let i = Math.max(0, results.length - preceding); pair && i < calls.length; i++) {
          pair(calls[i]!.index)
        }
        continue
      }
      // Raw IDs can span steps. Only attach a result if every valid ordering pairs it here.
      let needed = scoped ? preceding + calls.length : results.length
      let lastSuccess = needed < preceding + calls.length ? results.length - 1 : -1
      for (let slot = calls.length - 1; slot >= 0; slot--) {
        const { task: item, index, answered, depth } = calls[slot]!
        const position = depth === undefined ? preceding + slot : answered + depth
        const result = needed > position ? results[position] : undefined
        needed = Math.max(answered, needed - 1)
        while (lastSuccess >= 0 && (lastSuccess > position || results[lastSuccess]!.failed)) {
          lastSuccess--
        }
        const failed = result?.failed
        if (item && item.body.kind === 'tool-call' && item.body.state !== 'failed') {
          const { body } = item
          const inferredDepth = depth === undefined ? position - answered : 0
          if (
            failed ||
            (completeImport &&
              failed === undefined &&
              lastSuccess < needed &&
              (body.taskInputShortened || dshTodoInput(body.input)))
          ) {
            report(item, { ...body, state: 'failed' }, index)
          } else if (completeImport && failed === false && inferredDepth > 0) {
            report(item, { ...body, dshPrecedingCalls: inferredDepth }, index)
          }
        }
        if (pair && (!result || preceding || calls.length > 1)) {
          pair(index, result?.index)
        }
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
