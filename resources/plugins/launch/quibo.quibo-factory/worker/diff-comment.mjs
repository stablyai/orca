import { findArchitect } from './architect.mjs'
import { failure, MESSAGE_MAX_LENGTH, required, SendRefused, withMessages } from './compose.mjs'
import { openReader } from './reader.mjs'
import { isFixtureMode } from './quibo-core.mjs'
import { createFixtureHost, createHerdrAdapter, parseWorkerName } from './quibo-herdr.mjs'
import { sendBlocked } from './sample-mode.mjs'
import { matchWorkspaces } from './worktree.mjs'

const lineNumber = (value) => {
  if (!Number.isInteger(value) || value < 1) {
    throw new SendRefused('Invalid line range')
  }
  return value
}

function parseComment(input) {
  // A newline in a path could forge another header line.
  const filePath = required(input?.filePath, 'File path').replace(/\p{Cc}+/gu, ' ')
  const endLine = lineNumber(input?.endLine)
  const startLine = lineNumber(input?.startLine ?? endLine)
  const instruction = required(input?.instruction, 'Instruction').trim()
  const firstLine = lineNumber(input?.hunk?.firstLine)
  const lines = Array.isArray(input?.hunk?.lines) ? input.hunk.lines.map(String) : []
  return { filePath, startLine, endLine, instruction, firstLine, lines }
}

function renderComment(comment, maxLines) {
  const { filePath, startLine, endLine, instruction, firstLine, lines } = comment
  const numbered = lines.slice(0, maxLines).map((line, index) => {
    const number = firstLine + index
    const mark = number >= startLine && number <= endLine ? '>' : ' '
    return `${mark} ${number} | ${line}`
  })
  if (maxLines < lines.length) {
    numbered.push('(hunk truncated)')
  }
  const hunk = numbered.join('\n')
  // The fence outgrows any backtick run inside, so the code cannot close it early.
  const longest = Math.max(2, ...(hunk.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  return [
    `File: ${filePath}`,
    `Lines: ${startLine === endLine ? endLine : `${startLine}-${endLine}`}`,
    '',
    `${fence}\n${hunk}\n${fence}`,
    '',
    'Instruction:',
    instruction
  ].join('\n')
}

/** Shortens code context until the message fits; instructions are never cut. */
function fitMessage(comments, render) {
  for (let max = Math.max(...comments.map((c) => c.lines.length)); max >= 0; max -= 1) {
    const message = render(max)
    if (message.length <= MESSAGE_MAX_LENGTH) {
      return message
    }
  }
  throw new SendRefused(`Message is longer than ${MESSAGE_MAX_LENGTH} characters`)
}

/** Plain-text send_message body giving the receiving agent the exact file and lines. */
export function diffCommentMessage(input) {
  const ticketId = required(input?.ticketId, 'Ticket').trim()
  const comment = parseComment(input)
  return fitMessage(
    [comment],
    (max) => `Diff comment for ticket ${ticketId}\n${renderComment(comment, max)}`
  )
}

/** One message carrying every queued comment, so the agent reads the review as a whole. */
export function diffBundleMessage(input) {
  const ticketId = required(input?.ticketId, 'Ticket').trim()
  if (!Array.isArray(input?.comments) || input.comments.length === 0) {
    throw new SendRefused('The review bundle is empty')
  }
  const comments = input.comments.map(parseComment)
  const total = comments.length
  const title = `Review bundle for ticket ${ticketId} (${total} ${total === 1 ? 'comment' : 'comments'})`
  return fitMessage(comments, (max) =>
    [
      title,
      ...comments.map((comment, i) => `[${i + 1}/${total}]\n${renderComment(comment, max)}`)
    ].join('\n\n')
  )
}

/** Live agents that can take a comment on the one ticket this workspace belongs to. */
export function diffCommentTargets(workspace, tickets, agents) {
  const matches = tickets.filter((ticket) => matchWorkspaces(ticket.id, [workspace]).length > 0)
  if (matches.length !== 1) {
    return { ticketId: null, agents: [] }
  }
  const ticketId = String(matches[0].id)
  const workers = agents.filter((agent) => {
    const parsed = agent.alive ? parseWorkerName(agent.name ?? '') : null
    return parsed?.role !== 'architect' && parsed?.ticketId === ticketId.toUpperCase()
  })
  return {
    ticketId,
    agents: [
      ...workers.map((agent) => ({ name: agent.name, role: 'worker' })),
      { name: findArchitect(agents)?.name ?? 'architect', role: 'architect' }
    ]
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
async function listAgents(orca) {
  try {
    const session = String((await orca.settings.get('herdrSession')) ?? '').trim()
    const host = isFixtureMode()
      ? createFixtureHost()
      : createHerdrAdapter({ session: session || undefined })
    return await host.agents()
  } catch {
    // Without herdr the architect can still be addressed through the hub.
    return []
  }
}

export function repliesTo(rows, ids) {
  const wanted = new Set(ids.map(String))
  return rows
    .filter((row) => row.reply_to != null && wanted.has(String(row.reply_to)))
    .map((row) => ({
      replyTo: String(row.reply_to),
      id: String(row.id),
      sender: String(row.sender ?? ''),
      text: String(row.text ?? ''),
      at: Date.parse(row.created_at) || 0
    }))
    .sort((a, b) => a.at - b.at)
}

/** Reads SQL directly: the MCP inbox would mark the replies as read. */
async function readReplies(orca, ids) {
  if (!Array.isArray(ids) || ids.length === 0 || (await sendBlocked(orca))) {
    return []
  }
  try {
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    const reader = await openReader(envFile, false)
    try {
      return repliesTo(await reader.messages({ limit: 200 }), ids)
    } finally {
      await reader.close()
    }
  } catch {
    // Errors can carry the DSN, and a card without a reply is the safe fallback.
    return []
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function registerDiffComment(orca, session, readTickets) {
  orca.commands.register('send-diff-comment', async (args) => {
    const none = { ticketId: null, agents: [] }
    if (args?.op === 'targets') {
      const { name, branch, path } = args.workspace ?? {}
      if (typeof path !== 'string' || (await sendBlocked(orca))) {
        return none
      }
      try {
        const tickets = await readTickets()
        return diffCommentTargets({ name, branch, path }, tickets, await listAgents(orca))
      } catch {
        // No factory database means no targets; the note flow stays as it was.
        return none
      }
    }
    if (args?.op === 'replies') {
      return { replies: await readReplies(orca, args.ids) }
    }
    if (args?.op !== 'send' && args?.op !== 'send-bundle') {
      // Run from the command palette: there is no comment to send.
      return { error: 'Add a note on a diff line and choose a factory agent.' }
    }
    try {
      const to = required(args.to, 'Recipient').trim()
      const text = args.op === 'send' ? diffCommentMessage(args) : diffBundleMessage(args)
      let sent
      await withMessages(orca, session, async (client) => {
        sent = await client.sendMessage({ to, text, ticket: args.ticketId.trim() })
      })
      return { error: null, messageId: sent?.id === undefined ? null : String(sent.id) }
    } catch (error) {
      return { error: failure(error) }
    }
  })
}
