import type { StructuredAgentSessionTargetSelection as Picked } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { SetTargetSelectionParams } from '../../shared/rpc-contract/structured-agent-session/structured-agent-session-core-params'
import { structuredTargetSelectionsEqual } from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'

const Journal = lazyZodSchema(() => {
  const pick = SetTargetSelectionParams.shape.targetSelection
  return z.strictObject({
    id: z.uuid(),
    bot: z.string().min(1),
    rows: z.array(
      z.strictObject({
        session: z.string().min(1),
        provider: z.string(),
        before: pick,
        planned: pick
      })
    )
  })
})

type Batch = z.infer<typeof Journal>
type Store = Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>
type Slot = { file: string; pending?: Batch; sessions: Set<string> }
const slots = new WeakMap<Store, Slot>()

export function botSwitchPending(store: Store, session: string, owner?: string): boolean {
  const slot = slots.get(store)
  return !!slot?.sessions.has(session) && slot.pending?.id !== owner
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
export async function openBotSwitchJournal(
  store: Store,
  directory: string,
  committed: (bot: string) => string | undefined
) {
  const file = join(directory, 'bot-provider-switch.json')
  const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') {
      throw error
    }
    return null
  })
  if (raw !== null) {
    const batch = Journal.parse(JSON.parse(raw))
    if (committed(batch.bot) !== batch.id) {
      await restore(store, batch)
    }
    await rm(file)
  }
  slots.set(store, { file, sessions: new Set() })
}

export async function beginBotSwitch(
  store: Store,
  bot: string,
  rows: { session: string; provider: string; before: Picked | null; planned: Picked | null }[]
) {
  const slot = slots.get(store)
  if (!slot || slot.pending) {
    return null
  }
  const batch = Journal.parse({ id: randomUUID(), bot, rows })
  slot.pending = batch
  slot.sessions = new Set(rows.map((r) => r.session))
  const release = () => {
    slot.pending = undefined
    slot.sessions.clear()
  }
  const temp = `${slot.file}.${batch.id}.tmp`
  try {
    await writeFile(temp, JSON.stringify(batch), { mode: 0o600, flush: true, flag: 'wx' })
    await rename(temp, slot.file)
  } catch (error) {
    release()
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
  return {
    id: batch.id,
    async finish(committed: boolean) {
      if (!committed) {
        await restore(store, batch)
      }
      await rm(slot.file)
      release()
    }
  }
}
