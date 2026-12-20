import { z } from 'zod'
import type { Queryable } from '../contracts'

export const doctorLimits = {
  maxConcurrent: z.number().int().nonnegative().default(2),
  maxPerWindow: z.number().int().nonnegative().default(10),
  windowMinutes: z.number().positive().default(60)
}

export type DoctorLimits = z.infer<z.ZodObject<typeof doctorLimits>>

/** Why another run may not start now, or null. Call under the lock that also records the run. */
export async function doctorRefusal(
  tx: Queryable,
  limits: DoctorLimits,
  now: Date
): Promise<string | null> {
  const since = new Date(now.getTime() - limits.windowMinutes * 60_000)
  const [used] = await tx.query<{ running: number; recent: number }>(
    `SELECT count(*) FILTER (WHERE state = 'running')::int AS running,
            count(*) FILTER (WHERE state <> 'refused' AND started_at > $1)::int AS recent
     FROM doctor_runs`,
    [since]
  )
  if (used.running >= limits.maxConcurrent) {
    return `${limits.maxConcurrent} doctor runs may work at once`
  }
  if (used.recent >= limits.maxPerWindow) {
    return `${limits.maxPerWindow} doctor runs may start per ${limits.windowMinutes} minutes`
  }
  return null
}
