import { z } from 'zod'

const name = z.string().min(1).max(200)
const changedAt = z.iso.datetime()

// Sessions are named, not identified by PTY ID: daemon IDs mean nothing on another machine.
export const sessionSyncChangeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('active'),
    key: z.literal('view'),
    value: z.strictObject({
      workspace: name.nullable(),
      ticket: name.nullable(),
      session: name.nullable()
    }),
    changedAt
  }),
  // Unpinning writes `false`; deleting the row would let a stale device pin it again.
  z.strictObject({ kind: z.literal('pin'), key: name, value: z.boolean(), changedAt }),
  // Highest message ID read in the named inbox; it never moves backwards.
  z.strictObject({ kind: z.literal('ack'), key: name, value: z.int().nonnegative(), changedAt }),
  z.strictObject({
    kind: z.literal('layout'),
    key: name,
    value: z.json().refine((value) => value !== null, 'Use a non-null layout value'),
    changedAt
  })
])

export type SessionSyncChange = z.infer<typeof sessionSyncChangeSchema>
export type SessionSyncRecord = SessionSyncChange & { deviceId: string }

/** One change per row: Postgres refuses an upsert that touches the same row twice. */
export function collapseSessionSyncChanges(changes: SessionSyncChange[]): SessionSyncChange[] {
  const rows = new Map<string, SessionSyncChange>()
  for (const change of changes) {
    const id = JSON.stringify([change.kind, change.key])
    const previous = rows.get(id)
    const wins =
      !previous ||
      (change.kind === 'ack'
        ? change.value > Number(previous.value)
        : Date.parse(change.changedAt) >= Date.parse(previous.changedAt))
    if (wins) {
      rows.set(id, change)
    }
  }
  return [...rows.values()]
}
