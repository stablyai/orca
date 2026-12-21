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
// A panel refuses text over 16 KiB.
const TEXT_LIMIT = 2000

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
          text: clip(row.text ?? ''),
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

/** @param {string} text */
function clip(text) {
  return text.length > TEXT_LIMIT ? `${text.slice(0, TEXT_LIMIT)}…` : text
}
