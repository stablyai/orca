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

export function needsDshResultPairing(item: AgentJournalRenderItem): boolean {
  const { body } = item
  return (
    (body.kind === 'tool-call' ? !!body.dshPrecedingCalls : !!toolResult(body)?.isError) &&
    item.itemId.startsWith('legacy:dsh:')
  )
}

// Count before the import retains just its newest rows. Never retain an evicted tool payload.
export function trackDshImportOrder(limit: number) {
  const open = new Map<string, number>()
  let used = 0
  let untracked = 0
  return (body: AgentJournalItemBody): void => {
    const call = body.kind === 'tool-call' ? body : undefined
    const id = call?.callId ?? toolResult(body)?.callId
    if (!id) {
      return
    }
    const depth = open.get(id) ?? 0
    // Charge the UTF-16 key and an entry allowance even for tiny IDs.
    const cost = id.length * 2 + 64
    if (call) {
      if (depth === 0) {
        if (untracked || used + cost > limit) {
          // Until the overflow drains, an unseen ID may still owe an earlier call its result.
          if (untracked && isDshTodoWriteName(call.name)) {
            call.state = 'failed'
          }
          untracked++
          return
        }
        used += cost
      }
      call.dshPrecedingCalls = depth
      open.set(id, depth + 1)
    } else if (depth > 1) {
      open.set(id, depth - 1)
    } else if (open.delete(id)) {
      used -= cost
    } else if (untracked) {
      untracked--
    }
  }
}

type CallGroup<T> = {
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
    if (!callId) {
      return
    }
    const identity = 'identity' in item ? item.identity : parseAgentJournalItemKey(item.itemId)
    if (identity?.provider !== 'legacy' || identity.agent !== 'dsh') {
      return
    }
    const key = JSON.stringify([identity.sessionId, callId])
    let group = groups.get(key)
    if (!group) {
      group = { preceding: 0, results: [], calls: [] }
      groups.set(key, group)
    }
    if (body.kind === 'tool-call') {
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
    for (const { calls, results, preceding } of groups.values()) {
      if (!calls.some(({ task }) => task)) {
        continue
      }
      for (const [slot, { task: item, index, answered, depth }] of calls.entries()) {
        // Only older imports need to infer missing calls from surplus results.
        const position = depth === undefined ? preceding + slot : answered + depth
        const result = results[position]
        const failed = result?.failed
        if (item && item.body.kind === 'tool-call' && item.body.state !== 'failed') {
          const { body } = item
          if (
            failed ||
            (completeImport &&
              failed === undefined &&
              (body.taskInputShortened || dshTodoInput(body.input)))
          ) {
            report(item, { ...body, state: 'failed' }, index)
          } else if (
            completeImport &&
            failed === false &&
            position > answered &&
            depth === undefined
          ) {
            report(item, { ...body, dshPrecedingCalls: position - answered }, index)
          }
        }
        if (pair && (preceding || calls.length > 1)) {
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
  if (items[0] && 'identity' in items[0]) {
    tracker.finish(true)
    return
  }
  tracker.finish(false, (index, matching) => {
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
