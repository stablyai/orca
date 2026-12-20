import { publishSwitchSeats, retryWhileWaiting, type Pending } from './bot-switch-retry'
import { AGENT_SESSION_WRITE_NOTICE_COPY } from '../../shared/agent-session/failures/agent-session-write-notice-copy'
import type { StructuredAgentSessionTargetSelection as Picked } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { randomUUID } from 'node:crypto'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { syncSwitchDirectory, retireSwitchJournal } from './bot-switch-directory'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Journal, type Batch } from './bot-switch-schema'
import { structuredTargetSelectionsEqual } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'

export type ConfirmBotSwitch = (request: {
  bot: string
  name: string
  session: string
  wholeBot: boolean
  agent: string
  model?: string
  effort?: string
  signal?: AbortSignal
}) => Promise<boolean>

type Store = Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord' | 'flushBotSwitch'>
type Publish = (sessionId: string) => void | Promise<void>
type Slot = {
  blocked?: (session: string) => boolean
  stopped?: boolean
  file: string
  pending?: Pending
  cleanup?: boolean
  active: Map<string, number>
}
const slots = new WeakMap<object, Slot>()
const openings = new WeakMap<Store, Promise<void>>()

// Reserve synchronously through the last asynchronous write. A batch cannot snapshot an in-flight pick.
export function enterBotChat(store: object, session: string, owner?: string) {
  const slot = slots.get(store)
  if (!slot) {
    return () => {}
  }
  if (slot.stopped || slot.blocked?.(session)) {
    return null
  }
  const pending = slot.pending
  if (pending?.sessions.has(session) && pending.id !== owner) {
    if (pending.recover) {
      void pending.recover().catch(() => undefined)
    }
    return null
  }
  slot.active.set(session, (slot.active.get(session) ?? 0) + 1)
  return () => {
    const count = (slot.active.get(session) ?? 1) - 1
    if (count) {
      slot.active.set(session, count)
    } else {
      slot.active.delete(session)
    }
  }
}

// A room post survives restart, but its automation's withdrawal callback does not.
// Own the seat before persisting anything and through admission, including across room unlock.
export function enterAutomationSeat(store: Store, session: string) {
  const leave = enterBotChat(store, session)
  if (!leave) {
    throw new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
  }
  return leave
}

export class BotSwitchStoreRetired extends Error {}

// Group delivery already owns a durable reservation. Leave it pending until the switch releases.
export async function waitForBotSwitch(store: Store, session: string) {
  const slot = slots.get(store)
  const pending = slot?.pending
  if (pending?.sessions.has(session)) {
    pending.waiting = true
    retryWhileWaiting(pending)
    await pending.sessions.get(session)?.promise
  }
  if (slot?.stopped || slot?.blocked?.(session)) {
    throw new BotSwitchStoreRetired(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
  }
}

// Retire before the next store can reuse the same journal path. Leave failed
// transactions on disk for the next owner, without admitting stale waiters.
export async function stopBotSwitchJournal(store: Store) {
  // An install timeout can detach startup before recovery registers its slot.
  await openings.get(store)?.catch(() => undefined)
  const slot = slots.get(store)
  if (!slot) {
    return
  }
  slot.stopped = true
  const pending = slot.pending
  if (pending) {
    pending.stopped = true
    clearTimeout(pending.timer)
    pending.recover = undefined
    await pending.writing?.catch(() => undefined)
    await pending.saving?.catch(() => undefined)
    await pending.running?.catch(() => undefined)
    pending.release()
  }
}

async function restore(store: Store, batch: Batch): Promise<void> {
  for (const row of batch.rows) {
    const record = store.getRecord(row.session)
    if (
      !record ||
      record.provider !== row.provider ||
      !structuredTargetSelectionsEqual(record.stagedTargetSelection, row.planned ?? undefined) ||
      structuredTargetSelectionsEqual(record.stagedTargetSelection, row.before ?? undefined)
    ) {
      continue
    }
    await store.updateRecord(
      row.session,
      {
        kind: 'staged-target-selection',
        targetSelection: row.before,
        now: Date.now()
      },
      () => {
        if (store.getRecord(row.session) !== record) {
          throw new Error('Chat changed during provider recovery')
        }
      }
    )
    const restored = store.getRecord(row.session)
    if (
      !restored ||
      !structuredTargetSelectionsEqual(restored.stagedTargetSelection, row.before ?? undefined)
    ) {
      throw new Error('Incomplete bot provider recovery')
    }
  }
}

// Recover before the host can admit a send. The Home write carries the commit ID.
async function initialize(
  store: Store,
  directory: string,
  committed: (bot: string) => string | undefined = () => undefined,
  publish?: Publish,
  affected: (session: string) => boolean = () => true,
  repair?: Repair
) {
  const file = join(directory, 'bot-provider-switch.json')
  const slot: Slot = { file, active: new Map() }
  let batch: Batch | undefined
  try {
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') {
        throw error
      }
      return null
    })
    if (raw !== null) {
      batch = Journal.parse(JSON.parse(raw))
    }
  } catch {
    // A damaged journal must never be replaced by the next switch.
    console.warn(
      '[bot-switch] Cannot read bot-provider-switch.json. Bot chats are held until repair and restart.'
    )
    slot.blocked = affected
  }
  if (batch) {
    const saved = committed(batch.bot) === batch.id
    const recovery = ownBatch(store, slot, batch, repair)
    // Known sessions remain fenced by the pending batch; unrelated chats may start.
    await recovery.finish(saved, publish).catch(() => {
      if (slot.pending) {
        slot.pending.waiting = true
        retryWhileWaiting(slot.pending)
      }
    })
  }
  slots.set(store, slot)
}

export function openBotSwitchJournal(...args: Parameters<typeof initialize>) {
  const [store] = args
  const existing = openings.get(store)
  if (existing) {
    return existing
  }
  const opening = initialize(...args).catch((error: unknown) => {
    openings.delete(store)
    throw error
  })
  openings.set(store, opening)
  return opening
}

export async function beginBotSwitch(
  store: Store,
  bot: string,
  rows: { session: string; provider: string; before: Picked | null; planned: Picked | null }[]
) {
  const slot = slots.get(store)
  if (
    !slot ||
    slot.stopped ||
    slot.blocked ||
    slot.pending ||
    rows.some((row) => slot.active.has(row.session))
  ) {
    await slot?.pending?.recover?.()
    return null
  }
  const batch = Journal.parse({ id: randomUUID(), bot, rows })
  const owned = ownBatch(store, slot, batch)
  owned.pending.writing = writeJournal(slot, batch, owned)
  await owned.pending.writing
  return slot.stopped
    ? null
    : {
        id: batch.id,
        finish: owned.finish,
        save<T>(write: () => Promise<T>) {
          if (slot.stopped || slot.pending !== owned.pending) {
            throw new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
          }
          // The Home marker must never outlive the SQLite selections it commits.
          const saving = Promise.resolve().then(async () => {
            if (batch.rows.length) {
              await store.flushBotSwitch(batch.rows[0].session)
            }
            if (slot.stopped) {
              throw new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending)
            }
            return write()
          })
          owned.pending.saving = saving
          return saving
        }
      }
}

async function writeJournal(slot: Slot, batch: Batch, owned: ReturnType<typeof ownBatch>) {
  const temp = `${slot.file}.${batch.id}.tmp`
  try {
    if (slot.cleanup) {
      await rm(slot.file, { force: true })
      await rm(`${slot.file}.retired`, { force: true })
      slot.cleanup = false
    }
    await writeFile(temp, JSON.stringify(batch), { mode: 0o600, flush: true, flag: 'wx' })
    await renameFileWithWindowsRetryAsync(temp, slot.file)
  } catch (error) {
    owned.pending.release()
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  try {
    await syncSwitchDirectory(slot.file)
  } catch (error) {
    // No staging has happened. Retire the visible journal before admitting new picks.
    await owned.finish(false)
    throw error
  }
}

type Repair = (bot: string) => Promise<void>
function ownBatch(store: Store, slot: Slot, batch: Batch, repair?: Repair) {
  const pending: Pending = {
    id: batch.id,
    sessions: new Map(batch.rows.map((row) => [row.session, Promise.withResolvers<void>()])),
    release: () => {
      clearTimeout(pending.timer)
      pending.recover = undefined
      slot.pending = undefined
      for (const seat of pending.sessions.values()) {
        seat.resolve()
      }
    }
  }
  slot.pending = pending
  const complete = async (committed: boolean, publish: Publish) => {
    if (!committed) {
      await restore(store, batch)
      if (batch.rows.length) {
        await store.flushBotSwitch(batch.rows[0].session)
      }
    }
    await repair?.(batch.bot)
    await publishSwitchSeats(pending, committed, publish)
    await retireSwitchJournal(slot, committed)
    pending.release()
  }
  return {
    pending,
    async finish(committed: boolean, publish: Publish = () => {}) {
      const recover = () => {
        if (pending.stopped) {
          return Promise.reject(new Error(AGENT_SESSION_WRITE_NOTICE_COPY.botSwitchPending))
        }
        pending.running ??= complete(committed, publish).catch((error: unknown) => {
          pending.running = undefined
          throw error
        })
        return pending.running
      }
      try {
        await recover()
      } catch {
        pending.recover = recover
        try {
          await recover()
        } finally {
          pending.waiting = true
          retryWhileWaiting(pending)
        }
      }
    }
  }
}
