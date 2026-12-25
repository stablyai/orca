import { afterEach, expect, it } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import type { JsonlRpcRecord } from '../../jsonl-rpc/peer'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import {
  insertPreviewRow,
  previewHistoryJournal,
  previewJournalDatabase,
  previewJournalReads
} from '../../native-chat/agent-session-journal/items/journal-preview-rows.test-support'
import type { StructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { recordingStructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import type Database from '../../sqlite/sync-database'
import { PiHistoryCapture, type PiHistoryAnchor } from './history/rpc-history-capture'
import { decodePiHistoryClaim, readPiHistoryJournalView } from './history/rpc-history-journal-view'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { PiRpcTurns } from './rpc-turns'

const databases: Database.Database[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

const TS = 1_791_281_821_988
// Pi's tree once the extension's custom_message entry (e2) lands after the opening claim (e1).
const ENTRIES = {
  entries: [
    { id: 'e1', parentId: null, type: 'message' },
    { id: 'e2', parentId: 'e1', type: 'custom_message' }
  ],
  leafId: 'e2'
}
const IDLE_STATE = { sessionFile: '/pi/s.jsonl', isStreaming: false, isCompacting: false }
const HANDLED = {
  type: 'response',
  command: 'prompt',
  success: true,
  data: { disposition: 'handled' }
}

function extensionMessage(display: boolean, content = 'hello'): JsonlRpcRecord[] {
  const message = { role: 'custom', customType: 'hello-msg', content, display, timestamp: TS }
  return [
    { type: 'message_start', message },
    { type: 'message_end', message }
  ]
}

/** Let queued captures, idle checks and journal reads run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

function chat(opts: { anchor?: PiHistoryAnchor; reattached?: boolean }) {
  // The chat's real journal: every write takes the next sequence, and capture and catch-up read it.
  const db = previewJournalDatabase()
  databases.push(db)
  db.prepare('UPDATE journal_chat_state SET last_sequence=0').run()
  const journal = previewHistoryJournal(previewJournalReads(db))
  const writes: {
    sequence: number
    kind: string
    scope?: string
    body?: AgentJournalItemBody
  }[] = []
  const claims: string[] = []
  const requests: { method: string; answer: () => void }[] = []
  let transitions = 0
  const lane = new JsonlRpcTimelineLane({
    sink: {
      tryAppendTransition: (transition) => {
        transitions++
        for (const step of transition.steps) {
          const sequence = writes.length + 1
          const { resolution } = step
          if (step.kind === 'item' && 'identity' in resolution && 'body' in resolution) {
            const { body } = resolution
            const turnScope = step.options.turnScope
            writes.push({ sequence, kind: resolution.kind, scope: turnScope?.kind, body })
            const itemId = agentJournalItemKey(resolution.identity)
            insertPreviewRow(db, { itemId, revision: 1, sequence, observedAt: 0, turnScope, body })
          } else {
            writes.push({ sequence, kind: resolution.kind })
          }
          db.prepare('UPDATE journal_chat_state SET last_sequence=?').run(sequence)
        }
        return { accepted: true }
      }
    },
    sessionId: 'chat',
    agent: 'pi',
    generation: 'g',
    namespace: 'chat',
    pauseReading: () => {},
    resumeReading: () => {},
    onInputAccepted: () => {},
    onFailed: (reason) => {
      throw new Error(reason)
    }
  })
  // Pi answers each request only when the test says so, so a test orders the replies.
  const request = (method: string) =>
    new Promise<unknown>((resolve) => {
      requests.push({
        method,
        answer: () => resolve(method === 'get_entries' ? ENTRIES : IDLE_STATE)
      })
    })
  const reply = async (method: string) => {
    await settle()
    const index = requests.findIndex((each) => each.method === method)
    expect(index).toBeGreaterThanOrEqual(0)
    requests.splice(index, 1)[0]!.answer()
    await settle()
  }
  const sink: StructuredAgentSessionEventSink = {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    written: async () => ({ ok: true }),
    journalHistory: () => journal
  }
  const history = new PiHistoryCapture(() => ({
    sessionId: 'chat',
    fence: 1,
    connection: { request },
    sink,
    drained: async () => {},
    activity: () => turns.activity,
    handle: () => ({ agent: 'pi', transport: 'jsonl-rpc', nativeId: 'pi.jsonl' }),
    persist: async ({ handle }) => void claims.push(handle.resumeCursor ?? ''),
    logger: recordingStructuredAgentSessionLogger().logger
  }))
  const turns: PiRpcTurns = new PiRpcTurns({
    lane,
    generation: 'g',
    send: async () => {},
    request,
    settled: () => {},
    idle: () => {},
    showsIdleRow: history.showsIdleRow,
    claimHistory: () => history.claim(),
    failed: (error) => {
      throw error
    },
    reattached: opts.reattached === true
  })
  history.start(opts.anchor)
  const systemRows = () =>
    writes.filter(({ body }) => body?.kind === 'message' && body.role === 'system')
  const lastClaim = () => decodePiHistoryClaim(claims.at(-1))
  const view = () => readPiHistoryJournalView(journal, new Set(['pi.jsonl']))
  const pending = () => requests.map(({ method }) => method)
  const receive = (frames: JsonlRpcRecord[]) => frames.forEach((frame) => turns.receive(frame))
  const dialogs = new PiRpcDialogCallbacks(
    lane,
    async () => {},
    () => {},
    null,
    () => {},
    turns
  )
  return {
    turns,
    dialogs,
    history,
    writes,
    claims,
    lastClaim,
    reply,
    pending,
    receive,
    transitions: () => transitions,
    systemRows,
    view
  }
}

const OPENED = { anchor: { entry: 'e1' } }

it("writes a slash command's extension message after the command's opener, then claims past the turn", async () => {
  const c = chat(OPENED)
  // Pi runs the command, and with it sendMessage, before it replies that the prompt was handled.
  void c.turns.submit('send-1', TS, { type: 'prompt', message: '/hello-msg' })
  await Promise.resolve()
  c.receive([...extensionMessage(false), ...extensionMessage(true)])
  expect(c.writes).toEqual([])
  c.turns.receive(HANDLED)
  await c.reply('get_state')
  await c.reply('get_entries')

  const kinds = c.writes.map(({ kind }) => kind)
  expect(kinds.slice(0, 3)).toEqual(['turn-open', 'turn-opener', 'guarded-item'])
  // It keeps the thread placement it had when Pi sent it, so the settled turn does not fold it away.
  expect(c.systemRows()).toMatchObject([
    { scope: 'thread', body: { blocks: [{ type: 'text', text: 'hello' }] } }
  ])
  const turnEnd = c.writes.at(-1)!
  expect(turnEnd.kind).toBe('timeline-settlement')
  expect(c.lastClaim()).toMatchObject({ entry: 'e2', sequence: turnEnd.sequence })
})

const NOTIFY = {
  type: 'extension_ui_request',
  id: 'n-1',
  method: 'notify',
  message: 'MCP servers: docs'
}
const NOTICE_ROW = {
  scope: 'thread',
  body: { kind: 'status', tone: 'notice', text: 'MCP servers: docs' }
}

it("writes a slash command's notify after the command's opener", async () => {
  const c = chat(OPENED)
  void c.turns.submit('send-1', TS, { type: 'prompt', message: '/mcp' })
  await Promise.resolve()
  c.dialogs.receive(NOTIFY)
  expect(c.writes).toEqual([])
  c.turns.receive(HANDLED)

  expect(c.writes.slice(0, 3)).toMatchObject([
    { kind: 'turn-open' },
    { kind: 'turn-opener' },
    { kind: 'guarded-item', ...NOTICE_ROW }
  ])
})

it('shows a notify outside any prompt at once, without claiming Pi history', async () => {
  // Notify is not Pi history, so it shows even before a capture could claim past it.
  const c = chat({})
  c.dialogs.receive(NOTIFY)
  await settle()

  expect(c.writes).toMatchObject([{ kind: 'guarded-item', ...NOTICE_ROW }])
  expect(c.pending()).toEqual([])
  expect(c.claims).toEqual([])
})

it('shows a held extension message on its own when Pi refuses the prompt', async () => {
  const c = chat(OPENED)
  void c.turns.submit('send-1', TS, { type: 'prompt', message: 'hi' })
  await Promise.resolve()
  c.receive(extensionMessage(true))
  c.turns.receive({ type: 'response', command: 'prompt', success: false, error: 'boom' })
  await c.reply('get_entries')

  expect(c.writes.map(({ kind }) => kind)).toEqual(['guarded-item'])
  expect(c.lastClaim()).toMatchObject({ entry: 'e2', sequence: 1 })
})

it('lets the latest claim win when an extension row lands while the turn-end capture reads Pi', async () => {
  const c = chat(OPENED)
  void c.turns.submit('send-1', TS, { type: 'prompt', message: '/hello-msg' })
  await Promise.resolve()
  c.turns.receive(HANDLED)
  await c.reply('get_state')
  // The turn-end capture read the journal cursor and now waits on Pi's entries.
  expect(c.pending()).toEqual(['get_entries'])
  c.receive(extensionMessage(true, 'later'))
  const [row] = c.systemRows()
  await c.reply('get_entries')
  await c.reply('get_entries')

  expect(c.claims).toHaveLength(1)
  expect(c.lastClaim()).toMatchObject({ entry: 'e2', sequence: row!.sequence })
})

it('claims past a message shown while idle even when a hidden one follows it', async () => {
  const c = chat(OPENED)
  c.receive([...extensionMessage(true), ...extensionMessage(false)])
  await c.reply('get_entries')

  expect(c.systemRows()).toHaveLength(1)
  // The hidden message neither supersedes the shown one's capture nor runs its own.
  expect(c.pending()).toEqual([])
  expect(c.claims.map(decodePiHistoryClaim)).toMatchObject([{ entry: 'e2', sequence: 1 }])
})

it('costs nothing for a hidden extension message outside a turn', async () => {
  const c = chat(OPENED)
  const activity = c.turns.activity
  c.receive(extensionMessage(false))
  await settle()

  expect(c.transitions()).toBe(0)
  expect(c.pending()).toEqual([])
  expect(c.claims).toEqual([])
  expect(c.turns.activity).toBe(activity)
})

it('leaves a message to catch-up until a capture can claim past it', async () => {
  // Before the open (or a reattach's start), and after a catch-up that failed to reach Pi's leaf.
  for (const c of [chat({}), chat({ reattached: true })]) {
    c.receive(extensionMessage(true))
    await settle()
    expect(c.systemRows()).toEqual([])
    expect(c.transitions()).toBe(0)
    expect(c.pending()).toEqual([])
  }
})

it('a live extension row is not own work for catch-up', async () => {
  const c = chat(OPENED)
  c.receive(extensionMessage(true))
  expect(c.systemRows()).toHaveLength(1)
  const view = await c.view()
  // Were its claim lost, a later open still imports work done in Pi's terminal since the last claim.
  expect(view).toMatchObject({
    hasRows: true,
    sequence: 1,
    ownWorkSequence: 0,
    accounted: new Set()
  })
})
