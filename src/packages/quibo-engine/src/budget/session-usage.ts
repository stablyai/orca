import { z } from 'zod'
import { USAGE_UNKNOWN, type Queryable, type RunUsage } from '../contracts'

const count = z.int().nonnegative()

/** Strips anything else, so no text from a session can reach the database. */
export const runUsageSchema = z.object({
  runner: z.string().min(1).max(100),
  agent: z.string().min(1).max(100),
  agentSessionId: z.string().max(200).nullable(),
  claimNumber: z.int().nonnegative(),
  step: z.string().min(1),
  startedAt: z.iso.datetime().nullable(),
  endedAt: z.iso.datetime().nullable(),
  models: z
    .array(
      z.object({
        model: z.string().min(1).max(100).nullable(),
        tokens: z
          .object({ input: count, output: count, cacheRead: count, cacheWrite: count })
          .nullable(),
        costUsd: z.number().nonnegative().max(1e12).nullable(),
        unknown: z.enum(USAGE_UNKNOWN).nullable()
      })
    )
    .min(1)
    .refine(
      (models) => models.every((part) => part.unknown || (part.tokens && part.costUsd !== null)),
      'A missing number needs a reason'
    )
})

export type UsageRun = { ticketId: string; machineId: string; uid: string; at: Date }

/** Adds a session's rows once, however often its run is settled again. False when nothing was new. */
export async function addSessionUsage(
  tx: Queryable,
  { ticketId, machineId, uid, at }: UsageRun,
  usage: RunUsage
): Promise<boolean> {
  // Checked as a whole: a second reading may name other models than the first.
  const known = await tx.query('SELECT 1 FROM session_usage WHERE session_uid = $1', [uid])
  if (known.length > 0) {
    return false
  }
  let added = false
  for (const { model, tokens, costUsd, unknown } of usage.models) {
    const rows = await tx.query(
      `INSERT INTO session_usage (uid, session_uid, ticket_id, machine_id, claim_number, step,
         runner, agent, agent_session_id, model, input_tokens, output_tokens, cache_read_tokens,
         cache_write_tokens, cost_usd, unknown, started_at, ended_at, recorded_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (uid) DO NOTHING RETURNING uid`,
      [
        `${uid}:${model ?? ''}`,
        uid,
        ticketId,
        machineId,
        usage.claimNumber,
        usage.step,
        usage.runner,
        usage.agent,
        usage.agentSessionId,
        model,
        tokens?.input ?? null,
        tokens?.output ?? null,
        tokens?.cacheRead ?? null,
        tokens?.cacheWrite ?? null,
        costUsd,
        unknown,
        usage.startedAt,
        usage.endedAt,
        at
      ]
    )
    added ||= rows.length > 0
  }
  return added
}
