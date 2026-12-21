import { PgReaderError } from './quibo-core.mjs'
import { MissingDsnError, openReader } from './reader.mjs'
import { noteInbox, sampleMode } from './sample-mode.mjs'
import {
  followMessages,
  humanNames,
  isFor,
  isUnread,
  messageFeed,
  showUnread
} from './unread.mjs'

const MESSAGE_LIMIT = 100
// The list stays small; an opened message loads its body up to the panel's Markdown limit (64 KiB).
const TEXT_LIMIT = 2000
const BODY_LIMIT = 60_000

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {Pick<ReturnType<typeof import('./engine.mjs').createEngineSource>, 'configured'>} engine
 */
export function registerInbox(orca, engine) {
  orca.panels.handle('messages-revision', async () => messageFeed.revision())

  // SQL only: MCP check_inbox would mark messages as read.
  orca.panels.handle('messages', async () => {
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    const sample = await sampleMode(orca)
    noteInbox(sample)
    try {
      // One reader per load, so a changed setting applies at once.
      const reader = await openReader(envFile, sample)
      try {
        followMessages(reader)
        const rows = await reader.messages({ limit: MESSAGE_LIMIT })
        const names = await humanNames(orca)
        const replied = new Set(rows.map((row) => row.reply_to).filter(Boolean).map(String))
        const messages = rows.map((row) => ({
          id: row.id,
          sender: row.sender ?? '',
          recipient: row.recipient ?? '',
          ticket: row.ticket ?? '',
          text: clip(row.text ?? '', TEXT_LIMIT),
          clipped: (row.text ?? '').length > TEXT_LIMIT,
          urgent: row.urgent === true,
          unread: isUnread(row),
          mine: isFor(row, names),
          at: Date.parse(row.created_at) || 0,
          status: deliveryStatus(row, replied)
        }))
        await showUnread(orca, messages.filter((message) => message.unread && message.mine).length)
        return { messages, error: null, sample }
      } finally {
        await reader.close()
      }
    } catch (error) {
      await showUnread(orca, 0)
      return { messages: [], error: mailError(error, await engine.configured()) }
    }
  })

  // The reader has no lookup by id; an openable message is one the list showed, so it is in the latest page.
  orca.panels.handle('message', async (input) => {
    const id = Number(input?.id)
    const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
    try {
      const reader = await openReader(envFile, await sampleMode(orca))
      try {
        const rows = await reader.messages({ limit: MESSAGE_LIMIT })
        const row = rows.find((each) => Number(each.id) === id)
        return row
          ? { text: clip(row.text ?? '', BODY_LIMIT), error: null }
          : { text: null, error: 'This message is no longer in the latest 100' }
      } finally {
        await reader.close()
      }
    } catch (error) {
      return { text: null, error: mailError(error, true) ?? 'Cannot load the message' }
    }
  })
}

/**
 * Null when a missing legacy DSN is no failure: with an engine, its tickets and goals are the source.
 * @param {unknown} error
 * @param {boolean} engineConfigured
 */
export function mailError(error, engineConfigured) {
  if (error instanceof MissingDsnError && engineConfigured) {
    return null
  }
  // Other errors may quote the connection string.
  return error instanceof PgReaderError || error instanceof MissingDsnError
    ? error.message
    : 'Cannot connect to the database. Check the Database env file setting.'
}

/** A column the engine does not have reads as absent, so the status stays at what is known. */
export function deliveryStatus(row, repliedIds) {
  if (repliedIds.has(String(row.id))) {
    return 'replied'
  }
  if (!isUnread(row)) {
    return 'acked'
  }
  return row.notified_at ? 'notified' : 'queued'
}

/** @param {string} text @param {number} limit */
function clip(text, limit) {
  return text.length > limit ? `${text.slice(0, limit)}…` : text
}
