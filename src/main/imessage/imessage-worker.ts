import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type SyncDatabase from '../sqlite/sync-database'
import { connect, recoverPending, type Reader } from './chat-db-reader'
import {
  isAccessPause,
  WAIT_FOR_ACCESS,
  DELIVERY_UNKNOWN,
  connectionKey,
  transaction,
  disconnect
} from './imessage-state'
import { requireIMessageHost } from './imessage-switch'
import { readProblem, retryRead } from './imessage-retry'
import type { Command, Result } from './imessage-transport'
import type { SendFile } from './imessage-outbound-files'
import { attemptReply, digest, readSelfChat, type Send } from './selfchat-engine'

export function lockLogin(profile: string, home?: string): DatabaseSync {
  requireIMessageHost()
  const dir = join(profile, 'imessage')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const lock = new DatabaseSync(join(dir, 'login.lock'))
  try {
    // Profiles keep their own state but must exclude other profiles on the same login too.
    if (home) {
      const shared = join(home, 'Library', 'Caches', 'orca-imessage')
      mkdirSync(shared, { recursive: true, mode: 0o700 })
      lock.prepare('ATTACH DATABASE ? AS login').run(join(shared, 'login.lock'))
    }
    lock.exec('BEGIN IMMEDIATE')
    return lock
  } catch {
    lock.close()
    throw new Error('IMESSAGE_LOCKED')
  }
}

export function workerCommands(
  state: SyncDatabase,
  path: string,
  send: Send,
  now = Date.now,
  sendFile?: SendFile
) {
  let reader: Reader | undefined
  return async (command: Command): Promise<Result> => {
    requireIMessageHost()
    if (command.kind === 'open' || command.kind === 'resume') {
      if (command.kind === 'resume') {
        const current = reader
        if (!current || current.connection.generation !== command.generation) {
          throw new Error('IMESSAGE_CONNECTION_CHANGED')
        }
        try {
          const target = { ...current.target, destinations: command.destinations }
          retryRead(() => connect(state, path, target, now(), current.connection))
        } catch (error) {
          if (error instanceof Error && error.message === 'IMESSAGE_BUSY') {
            throw error
          }
          return { outcome: readProblem(error) ?? 'database' }
        }
      } else if (command.setup) {
        if (!command.setup.botId) {
          throw new Error('IMESSAGE_INVALID_TARGET')
        }
        retryRead(() => connect(state, path, command.setup!, now()))
      }
      const binding = state.prepare('SELECT * FROM binding JOIN checkpoint USING(generation)').get()
      if (!binding) {
        return {}
      }
      const { generation, bot, owner, account, chat, dedicated } = binding
      if (
        typeof generation !== 'string' ||
        typeof bot !== 'string' ||
        typeof owner !== 'string' ||
        typeof account !== 'string' ||
        typeof chat !== 'string'
      ) {
        throw new Error('IMESSAGE_INVALID_BINDING')
      }
      const target = {
        address: owner,
        accountId: account,
        chatGuid: chat,
        botId: bot,
        ...(typeof dedicated === 'string' ? { dedicatedAccount: dedicated } : {})
      }
      const connection = { source: 'imessage' as const, generation }
      connectionKey(state, connection, target)
      reader = {
        state,
        path,
        target,
        connection,
        firstScan: command.kind === 'open' && !!command.setup
      }
      return {
        binding: {
          generation,
          botId: bot,
          owner,
          dedicated: dedicated !== null,
          address: target.dedicatedAccount ?? owner,
          accountId: account,
          deliveryUnknown: binding.paused === DELIVERY_UNKNOWN,
          pause: binding.paused === 0 ? null : isAccessPause(binding.paused) ? 'access' : 'manual'
        }
      }
    }
    const current = reader
    if (!current || current.connection.generation !== command.generation) {
      throw new Error('IMESSAGE_CONNECTION_CHANGED')
    }
    if (command.kind === 'scan' || command.kind === 'reply') {
      current.target = { ...current.target, destinations: command.destinations }
    }
    switch (command.kind) {
      case 'positions': {
        const row = state
          .prepare(
            'SELECT baseline,cursor,(SELECT count(*) FROM pending) AS pending FROM checkpoint WHERE generation=?'
          )
          .get(command.generation)
        if (
          typeof row?.baseline !== 'number' ||
          typeof row.cursor !== 'number' ||
          typeof row.pending !== 'number'
        ) {
          throw new Error('IMESSAGE_CONNECTION_CHANGED')
        }
        return { positions: { baseline: row.baseline, cursor: row.cursor, pending: row.pending } }
      }
      case 'pause': {
        const { changes } = state
          .prepare('UPDATE checkpoint SET paused=? WHERE generation=? AND paused<>?')
          .run(command.automatic ? WAIT_FOR_ACCESS : 1, command.generation, DELIVERY_UNKNOWN)
        return changes ? {} : { outcome: 'unknown' }
      }
      case 'scan': {
        try {
          retryRead(() => readSelfChat(current, now(), command.signature))
          current.firstScan = false
          return { rows: retryRead(() => recoverPending(current, now(), digest)) }
        } catch (error) {
          const outcome = readProblem(error)
          if (outcome) {
            return { outcome }
          }
          throw error
        }
      }
      case 'bindStop': {
        const { key, sessionId, turnId } = command
        // Remember the first target before cancelling. An unidentified turn is safe to try only once.
        const { changes } = state
          .prepare(`INSERT OR IGNORE INTO pending_stop_turn (key, session_id, turn_id)
            SELECT key, ?, ? FROM pending WHERE key = ?`)
          .run(sessionId, turnId, key)
        return {
          stopMatches:
            changes > 0 ||
            (turnId !== null &&
              Boolean(
                state
                  .prepare(
                    'SELECT 1 FROM pending_stop_turn WHERE key = ? AND session_id = ? AND turn_id = ?'
                  )
                  .get(key, sessionId, turnId)
              ))
        }
      }
      case 'ackThroughStop':
        transaction(state, () => {
          const through = state
            .prepare('SELECT source_id FROM observed WHERE key=? AND generation=?')
            .get(command.key, command.generation)?.source_id
          if (typeof through !== 'number') {
            return
          }
          // Messages can link an older row to the chat after Stop. Fence both the overlap
          // scan and the separate retry list for rows still missing their chat join.
          state
            .prepare('UPDATE checkpoint SET baseline=max(baseline,?) WHERE generation=?')
            .run(through, command.generation)
          state.prepare('DELETE FROM missing_join WHERE source_id<=?').run(through)
          state
            .prepare(`DELETE FROM pending WHERE key IN (
              SELECT p.key FROM pending p JOIN observed o ON o.key=p.key WHERE o.source_id<=?
            )`)
            .run(through)
        })
        return {}
      case 'ack':
        state
          .prepare('DELETE FROM pending WHERE key IN (SELECT value FROM json_each(?))')
          .run(JSON.stringify(command.keys))
        return {}
      case 'reply': {
        const max = Number.MAX_SAFE_INTEGER
        return { outcome: await attemptReply(current, command.reply, send, now(), max, sendFile) }
      }
      case 'disconnect':
        disconnect(state, current.connection, current.target)
        reader = undefined
        return {}
    }
  }
}
