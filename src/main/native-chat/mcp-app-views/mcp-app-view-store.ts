// View records live beside the host's chat journal, in a folder the agent is never given.

import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isDefinitiveAbsence } from '../../../shared/errors/definitive-filesystem-absence'
import { readNativeChatMcpApp } from '../../../shared/mcp-apps/mcp-app-tool-ui'
import {
  MCP_APP_VIEW_HTML_MAX_BYTES,
  MCP_APP_VIEW_RECORDS_PER_SESSION,
  MCP_APP_VIEW_RESULT_MAX_BYTES,
  type McpAppViewRecord
} from '../../../shared/mcp-apps/mcp-app-view-record'

const STORE_DIR_NAME = 'mcp-app-views'
const FOLDER_NAME = /^[0-9a-f]{32}$/
const RECORD_FILE = /^[0-9a-f]{32}\.json$/
// Room for every document the reader admits: JSON escapes a character into at most six, and the
// result is already bounded as JSON; the rest is the record's own fields.
const RECORD_MAX_CHARS =
  6 * MCP_APP_VIEW_HTML_MAX_BYTES + MCP_APP_VIEW_RESULT_MAX_BYTES + 1024 * 1024

export function mcpAppViewStoreRootFor(stateDirectory: string): string {
  return join(stateDirectory, STORE_DIR_NAME)
}

/** Hash arbitrary ids into one safe path segment each: no id ever names a path. */
function segment(id: string): string {
  return createHash('sha256').update(id, 'utf8').digest('hex').slice(0, 32)
}

export function mcpAppViewSessionFolderName(sessionId: string): string {
  return segment(sessionId)
}

export function isMcpAppViewSessionFolderName(name: string): boolean {
  return FOLDER_NAME.test(name)
}

function readRecord(text: string, sessionId: string, callId: string): McpAppViewRecord | null {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) {
    return null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: written by this store; the fields a reader acts on are checked below.
  const record = value as McpAppViewRecord
  return record.version === 1 &&
    record.sessionId === sessionId &&
    record.callId === callId &&
    readNativeChatMcpApp(record) !== null
    ? record
    : null
}

export type McpAppViewStore = {
  read: (sessionId: string, callId: string) => Promise<McpAppViewRecord | null>
  /** Applies one change to a record, after the changes already asked for; null leaves it as it is. */
  update: (
    sessionId: string,
    callId: string,
    change: (current: McpAppViewRecord | null) => McpAppViewRecord | null
  ) => Promise<McpAppViewRecord | null>
  /** Removes every record of a chat. */
  removeSession: (sessionId: string) => Promise<void>
}

export function createMcpAppViewStore(root: string): McpAppViewStore {
  // One queue per chat: a call's start and end are written in order, and creating a record and
  // trimming the oldest never interleave with another call of the same chat.
  const queues = new Map<string, Promise<unknown>>()
  // Chats deleted while this host runs; a late update must not write their folder again.
  const removed = new Set<string>()
  const enqueue = <T>(sessionId: string, run: () => Promise<T>): Promise<T> => {
    const key = folderOf(sessionId)
    const queued = (queues.get(key) ?? Promise.resolve()).then(run, run)
    const settled = queued.catch(() => undefined)
    queues.set(key, settled)
    void settled.then(() => {
      if (queues.get(key) === settled) {
        queues.delete(key)
      }
    })
    return queued
  }
  const folderOf = (sessionId: string): string => join(root, segment(sessionId))
  const fileOf = (sessionId: string, callId: string): string =>
    join(folderOf(sessionId), `${segment(callId)}.json`)

  const read = async (sessionId: string, callId: string): Promise<McpAppViewRecord | null> => {
    try {
      return readRecord(await readFile(fileOf(sessionId, callId), 'utf8'), sessionId, callId)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return null
      }
      throw error
    }
  }

  // A chat keeps its newest records; the oldest go when a new one would pass the limit.
  const trim = async (folder: string): Promise<void> => {
    const names = (await readdir(folder)).filter((name) => RECORD_FILE.test(name))
    if (names.length < MCP_APP_VIEW_RECORDS_PER_SESSION) {
      return
    }
    const aged = await Promise.all(
      names.map(async (name) => ({ name, at: (await stat(join(folder, name))).mtimeMs }))
    )
    aged.sort((a, b) => a.at - b.at)
    const excess = aged.slice(0, names.length - MCP_APP_VIEW_RECORDS_PER_SESSION + 1)
    await Promise.all(excess.map(({ name }) => rm(join(folder, name), { force: true })))
  }

  const write = async (record: McpAppViewRecord, created: boolean): Promise<void> => {
    const text = JSON.stringify(record)
    if (text.length > RECORD_MAX_CHARS) {
      throw new Error('MCP App view record exceeds its size limit')
    }
    const folder = folderOf(record.sessionId)
    await mkdir(folder, { recursive: true })
    if (created) {
      await trim(folder)
    }
    const file = fileOf(record.sessionId, record.callId)
    const temporary = `${file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, text, 'utf8')
      await rename(temporary, file)
    } catch (error) {
      await rm(temporary, { force: true })
      throw error
    }
  }

  return {
    // A reader sees every change asked for before it: a client reads right after the call ends.
    read: async (sessionId, callId) => {
      await queues.get(folderOf(sessionId))
      return removed.has(sessionId) ? null : read(sessionId, callId)
    },
    // After the updates already asked for, so none of them writes the folder back.
    removeSession: (sessionId) => {
      removed.add(sessionId)
      return enqueue(sessionId, () => rm(folderOf(sessionId), { recursive: true, force: true }))
    },
    update: (sessionId, callId, change) =>
      enqueue(sessionId, async () => {
        if (removed.has(sessionId)) {
          return null
        }
        const current = await read(sessionId, callId)
        const next = change(current)
        if (next) {
          await write(next, current === null)
        }
        return next ?? current
      })
  }
}
