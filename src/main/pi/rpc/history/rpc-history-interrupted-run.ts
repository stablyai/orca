import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type {
  AgentJournalItemBody,
  AgentJournalToolCallItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatMessage } from '../../../../shared/native-chat/native-chat-types'
import { jsonProperty } from '../../../../shared/json-stream/json-value-property'
import { journalToolPayload } from '../../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
import { journalLifecycleItemMutation } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import { legacyItemBody } from '../../../native-chat/agent-session-journal/history-import/journal-replacement-items'
import { providerTimelineKeyPart } from '../../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { PiSessionEntry } from './rpc-history-import'

/** More rows than this in one run can't be matched here; its history is left as it is. */
const MAX_RUN_ROWS = 4_096
const TIMESTAMP_NAME = /^t\d+$/

type PiRunRow = {
  identity: AgentJournalItemIdentity
  turnScope?: AgentJournalTurnScope
  /** A call row's saved fields, without its output: only a call is written over from these. */
  call?: AgentJournalToolCallItem
}

/**
 * The chat's own work after its last history claim: the turn a quit, crash or ended agent
 * interrupted, whose finished entries Pi saved while no app read them. `rows` are that run's live
 * rows by their provider key (`message:<gen>:<name>:<block>:<channel>`, `tool:<call>`).
 */
export type PiInterruptedRun = {
  after: number
  turns: number
  /** The chat's own prompts in that run; Pi's copies of them are never imported again. */
  prompts: number
  rows: Map<string, PiRunRow>
  /** Each message name's first live row and the generation that wrote it. */
  named: Map<string, { generation: string; row: PiRunRow }>
  /** A row this can't match to Pi's entries (an ordinal-named message, an unreadable key). */
  unmatched: boolean
}

export function piInterruptedRun(after: number): PiInterruptedRun {
  return { after, turns: 0, prompts: 0, rows: new Map(), named: new Map(), unmatched: false }
}

/** Counts one journal row of the chat's newest work, when it is newer than the claim. */
export function notePiRunRow(
  run: PiInterruptedRun,
  chatSessionId: string,
  item: { identity: AgentJournalItemIdentity | null; sequence: number; body: AgentJournalItemBody },
  scope: AgentJournalTurnScope | undefined,
  ownPrompt: boolean
): void {
  if (item.sequence <= run.after) {
    return
  }
  if (item.body.kind === 'turn') {
    run.turns += 1
  }
  if (ownPrompt) {
    run.prompts += 1
  }
  // A run that can't be imported keeps nothing more of the journal.
  if (run.unmatched || run.turns > 1) {
    run.rows.clear()
    run.named.clear()
    return
  }
  const { identity } = item
  const prefix = `item:p:${providerTimelineKeyPart(chatSessionId)}:`
  if (
    identity?.provider !== 'legacy' ||
    identity.agent !== 'pi' ||
    identity.sessionId !== chatSessionId ||
    !identity.recordId.startsWith(prefix)
  ) {
    return
  }
  const part = identity.recordId.slice(prefix.length)
  let key: string
  try {
    key = decodeURIComponent(part)
  } catch {
    run.unmatched = true
    return
  }
  const [, generation, name] = key.startsWith('message:') ? key.split(':') : []
  if (part.includes('#') || (name !== undefined && !TIMESTAMP_NAME.test(name))) {
    run.unmatched = true
  }
  if (run.rows.size >= MAX_RUN_ROWS) {
    run.unmatched = true
    return
  }
  const call = item.body.kind === 'tool-call' ? { ...item.body, output: undefined } : undefined
  const row = { identity, ...(scope ? { turnScope: scope } : {}), ...(call ? { call } : {}) }
  run.rows.set(key, row)
  if (name !== undefined && generation !== undefined && !run.named.has(name)) {
    run.named.set(name, { generation, row })
  }
}

/** The interrupted run is imported only when it is the chat's one turn since the claim (or, with
 *  no claim, its first turn) and every row of it can be matched to Pi's entries. */
export function resumablePiRun(
  run: PiInterruptedRun | null,
  claim: { sequence: number } | null,
  accounted: number
): PiInterruptedRun | null {
  const from = claim?.sequence ?? 0
  const resumable = run?.after === from && run.turns === 1 && !run.unmatched
  return resumable && (claim !== null || accounted === 0) ? run : null
}

/**
 * A finished entry of the interrupted run, written over its live rows (whole, as Pi saved it);
 * null when the run never showed it, so it is imported as itself.
 */
export function piRunReplacements(
  entry: PiSessionEntry,
  message: NativeChatMessage,
  run: PiInterruptedRun,
  entryIdentity: AgentJournalItemIdentity
): ReturnType<typeof journalLifecycleItemMutation>[] | null {
  const saved = jsonProperty(entry, 'message')
  const role = jsonProperty(saved, 'role')
  if (role === 'toolResult') {
    const row = run.rows.get(`tool:${String(jsonProperty(saved, 'toolCallId'))}`)
    const result = message.blocks[0]
    if (!row?.call || result?.type !== 'tool-result') {
      return null
    }
    const output = typeof result.output === 'string' ? result.output : ''
    return [
      mutation(row, {
        ...row.call,
        state: result.isError ? 'failed' : 'completed',
        output: journalToolPayload(output, false)
      })
    ]
  }
  if (role !== 'assistant') {
    return null
  }
  const name = `t${String(jsonProperty(saved, 'timestamp'))}`
  const shown = run.named.get(name)
  const content = jsonProperty(saved, 'content')
  const blocks: unknown[] = Array.isArray(content) ? content : []
  const calls = blocks.filter((block) => jsonProperty(block, 'type') === 'toolCall')
  const hasTextOrThinking = blocks.some((block) => {
    const type = jsonProperty(block, 'type')
    const text = jsonProperty(block, type === 'thinking' ? 'thinking' : 'text')
    return (type === 'text' || type === 'thinking') && typeof text === 'string' && text.length > 0
  })
  const firstShownTool = !shown
    ? calls
        .map((call) => run.rows.get(`tool:${String(jsonProperty(call, 'id'))}`))
        .find((row): row is PiRunRow => row !== undefined)
    : undefined
  if (!shown && (hasTextOrThinking || !firstShownTool)) {
    return null
  }
  const scope = shown ? shown.row.turnScope : firstShownTool?.turnScope
  const mutations: ReturnType<typeof journalLifecycleItemMutation>[] = []
  if (shown) {
    const { generation } = shown
    blocks.forEach((block, index) => {
      const type = jsonProperty(block, 'type')
      const text = jsonProperty(block, type === 'thinking' ? 'thinking' : 'text')
      if ((type !== 'text' && type !== 'thinking') || typeof text !== 'string') {
        return
      }
      const channel = type === 'text' ? 'assistant' : 'reasoning'
      const key = `message:${generation}:${name}:${index}:${channel}`
      const row = run.rows.get(key) ?? {
        identity: liveIdentity(shown.row.identity, key),
        turnScope: scope
      }
      mutations.push(
        mutation(row, { kind: 'message', role: channel, blocks: [{ type: 'text', text }] })
      )
    })
  }
  // Calls the run never showed are imported as Pi saved them, under the entry's own row. The
  // decoded calls keep Pi's order but not its call ids, so they are matched by position.
  const decoded = message.blocks.filter((block) => block.type === 'tool-call')
  const unseen = decoded.filter(
    (_, index) => !run.rows.has(`tool:${String(jsonProperty(calls[index], 'id'))}`)
  )
  if (unseen.length > 0) {
    mutations.push(
      mutation(
        { identity: entryIdentity, turnScope: scope },
        legacyItemBody({ ...message, blocks: unseen })
      )
    )
  }
  return mutations
}

function mutation(
  row: Pick<PiRunRow, 'identity' | 'turnScope'>,
  body: AgentJournalItemBody
): ReturnType<typeof journalLifecycleItemMutation> {
  return journalLifecycleItemMutation(
    { turnScope: row.turnScope ?? AGENT_JOURNAL_THREAD_SCOPE },
    row.identity,
    body
  )
}

/** Another key under the same live row spelling (the chat's session and namespace). */
function liveIdentity(like: AgentJournalItemIdentity, key: string): AgentJournalItemIdentity {
  if (like.provider !== 'legacy') {
    return like
  }
  const prefix = like.recordId.slice(0, like.recordId.indexOf(':', 'item:p:'.length) + 1)
  return { ...like, recordId: `${prefix}${providerTimelineKeyPart(key)}` }
}
