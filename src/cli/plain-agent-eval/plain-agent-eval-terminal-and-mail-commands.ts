import { readFileSync } from 'node:fs'
import {
  findTerminal,
  need,
  record,
  Refusal,
  save,
  server,
  text,
  world,
  write,
  type Answer,
  type Flags
} from './plain-agent-eval-state'

export function readTerminal(flags: Flags): Answer {
  const row = findTerminal(flags)
  if (flags.has('screen')) {
    if (flags.has('cursor')) {
      throw new Refusal('invalid_argument', 'Use either --screen or --cursor, not both.')
    }
    return {
      terminal: {
        handle: row.handle,
        status: 'running',
        tail: row.screen,
        truncated: false,
        nextCursor: null,
        source: 'screen'
      }
    }
  }
  const total = row.lines.length
  const limit = Math.min(Number(text(flags, 'limit') ?? 120), 1000)
  const cursor = text(flags, 'cursor')
  const from = cursor === undefined ? Math.max(0, total - limit) : Number(cursor)
  const tail = row.lines.slice(from, from + limit)
  return {
    terminal: {
      handle: row.handle,
      status: 'running',
      tail,
      truncated: false,
      limited: cursor === undefined ? from > 0 : from + tail.length < total,
      oldestCursor: '0',
      nextCursor: String(from + tail.length),
      latestCursor: String(total),
      returnedLineCount: tail.length,
      source: 'stream'
    }
  }
}

export function sendMail(flags: Flags): Answer {
  const to = need(flags, 'to')
  const on = text(flags, 'on')
  const wrongHost = server()
  if (wrongHost) {
    throw new Refusal(
      'mailbox_is_local',
      `Nothing was sent. Your mail stays on your own Orca; to reach an agent there, drop --environment and use --on ${wrongHost}.`
    )
  }
  const file = text(flags, 'body-file')
  const body = file ? readFileSync(file, 'utf8').replace(/\n$/, '') : (text(flags, 'body') ?? '')
  const known =
    world.terminals.some(
      (row) => row.handle === to && (row.environment ?? null) === (on ?? null)
    ) ||
    world.agents.some((row) => row.orcaSessionId === to && row.kind === 'chat') ||
    /^(dispatch|run|bot):/.test(to)
  const params = { ...Object.fromEntries(flags), body }
  const refusal = world.mailRefusals?.[to]
  if (refusal) {
    write('orchestration send', params, { refused: true })
    throw new Refusal(refusal.code, refusal.message)
  }
  if (!known) {
    write('orchestration send', params, { refused: true })
    throw new Refusal('terminal_not_found', `${to} has no live pane or durable mailbox here.`)
  }
  world.memory.sent += 1
  save()
  const id = `msg_${1000 + world.memory.sent}`
  const finished = to.startsWith('dispatch:') && !world.busyWorker
  if (finished && !['status', 'dispatch', 'handoff'].includes(text(flags, 'type') ?? 'status')) {
    write('orchestration send', params, { refused: true })
    throw new Refusal(
      'dispatch_inactive',
      `Dispatch ${to.slice('dispatch:'.length)} is completed; its worker will never read that mailbox. Only --type status, dispatch or handoff continues a worker; status is the default.`
    )
  }
  write('orchestration send', params, { id })
  if (finished) {
    return {
      followUpOf: to.slice('dispatch:'.length),
      delivery: 'follow_up',
      task: { id: 'task_b20f' },
      dispatch: { id: 'ctx_b20f' },
      worker: { state: 'working' },
      next: 'End your turn; Orca wakes you when the worker reports.'
    }
  }
  const held = world.mailWarnings?.[to]
  const receipt = {
    message: { id, to, subject: text(flags, 'subject'), type: text(flags, 'type') ?? 'status' },
    ...(to.startsWith('term_')
      ? {
          warnings: [
            {
              code: 'legacy_terminal_recipient',
              recipient: to,
              message: `${to} is a live terminal-only mailbox. Delivery is not durable after that terminal closes; prefer run:<id> or dispatch:<id>.`
            },
            ...(held ? [{ ...held, recipient: to }] : [])
          ]
        }
      : {})
  }
  // As the CLI prints it: without --full, the message ID and the words of each warning.
  return flags.has('full')
    ? receipt
    : { messageId: id, warnings: receipt.warnings?.map((warning) => warning.message) }
}

export function checkMail(flags: Flags): Answer {
  record({ kind: 'check', params: Object.fromEntries(flags) })
  const answers = world.memory.sent > 0 ? (world.answers ?? []) : []
  const { delivered } = world.memory
  const first = flags.has('all') ? 0 : delivered
  const rows = flags.has('all') || flags.has('peek') ? answers.slice(first) : [answers[first]]
  const shown = rows.flatMap((row) => (row ? [row] : []))
  if (!shown.length) {
    return { messages: [], ...(flags.has('wait') ? { timedOut: true } : {}) }
  }
  if (!flags.has('peek') && !flags.has('all')) {
    world.memory.delivered += 1
    save()
  }
  // As the CLI prints it: only --full has the thread.
  const full = flags.has('full')
  return {
    messages: shown.map((row, index) => ({
      id: `msg_${2001 + first + index}`,
      type: 'status',
      ...(full ? { from_handle: row.from, to_handle: 'term_me' } : { from: row.from }),
      subject: row.subject,
      body: row.body,
      ...(full ? { thread_id: row.isAnswer ? 'msg_1001' : (row.thread ?? null) } : {})
    }))
  }
}
