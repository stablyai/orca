import { parseJsonObject } from '../../../ai-vault/parsing/session-json-object'
import { asRecord } from '../../../ai-vault/parsing/session-record-fields'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'

/** Provider terminal proof belongs to the latest imported root, never to prose or a lease. */
export function createImportedForkTip() {
  let items: string[] = []
  let settled = false
  return {
    observe(id: string, role: string, terminal: boolean) {
      if (role === 'user') {
        items = []
        settled = false
      }
      items.push(id)
      if (role === 'assistant' || role === 'tool' || role === 'reasoning' || role === 'terminal') {
        settled = terminal
      }
    },
    settledItems: () => (settled ? items : [])
  }
}

export type ImportedForkTip = ReturnType<typeof createImportedForkTip>

export function observeOmpForkTip(
  tip: ImportedForkTip,
  line: string,
  identity: AgentJournalItemIdentity
): void {
  const raw = parseJsonObject(line)
  const native = asRecord(raw?.message)
  const role = native?.role
  if (
    raw?.type === 'message' &&
    (role === 'user' || role === 'assistant' || role === 'toolResult')
  ) {
    tip.observe(
      agentJournalItemKey(identity),
      role === 'toolResult' ? 'tool' : role,
      role === 'assistant' &&
        ['stop', 'length', 'aborted', 'error'].includes(String(native?.stopReason))
    )
  }
}

export function observeAntigravityForkTipRecord(
  tip: ImportedForkTip,
  raw: Record<string, unknown> | null,
  sessionId: string
): void {
  const step = typeof raw?.step_index === 'number' ? String(raw.step_index) : raw?.step_index
  if (typeof step !== 'string' || !/^\d+$/.test(step)) {
    return
  }
  const source = raw?.source
  const type = raw?.type
  const status = raw?.status
  if (source === 'SYSTEM' && type === 'CHECKPOINT') {
    return
  }
  const key = agentJournalItemKey({
    provider: 'legacy',
    agent: 'antigravity',
    sessionId,
    recordId: `step:${step}`
  })
  if (
    (source === 'USER_EXPLICIT' || source === 'USER') &&
    (type === 'USER_INPUT' || type === 'REQUEST')
  ) {
    tip.observe(key, 'user', false)
  } else if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
    const hasToolCalls = Array.isArray(raw?.tool_calls) && raw.tool_calls.length > 0
    const terminal =
      status === 'ERROR' ||
      status === 'CANCELED' ||
      status === 'CANCELLED' ||
      (!hasToolCalls && status === 'DONE')
    tip.observe(key, 'assistant', terminal)
  } else if (source === 'SYSTEM' && type === 'ERROR_MESSAGE' && status === 'DONE') {
    tip.observe(key, 'terminal', true)
  } else if (source === 'SYSTEM' && type === 'SYSTEM_MESSAGE') {
    const content = typeof raw?.content === 'string' ? raw.content : ''
    const stopped =
      content.includes('All your subagents and background tasks have been stopped') ||
      content.includes('stopped due to user force cancellation') ||
      content.includes('stopped due to server restart')
    tip.observe(key, 'terminal', stopped)
  } else {
    tip.observe(key, 'tool', false)
  }
}

export function observeAntigravityForkTip(
  tip: ImportedForkTip,
  line: string,
  sessionId: string
): void {
  observeAntigravityForkTipRecord(tip, parseJsonObject(line), sessionId)
}
