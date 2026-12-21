import { z } from 'zod'
import { EngineError, type Actor, type Claim, type LaunchOptions } from '../contracts'

const launchSchema = z.strictObject({
  reopen: z.boolean().optional(),
  reason: z.string().optional()
})

/** The reason to reopen with, or null when the caller did not ask to reopen. */
export function reopenReason(options: LaunchOptions | undefined): string | null {
  const parsed = launchSchema.safeParse(options ?? {})
  if (!parsed.success) {
    throw new EngineError('invalid', `launch options: ${parsed.error.message}`)
  }
  const { reopen, reason } = parsed.data
  if (!reopen) {
    if (reason !== undefined) {
      throw new EngineError('invalid', 'A launch reason goes with reopen')
    }
    return null
  }
  if (!reason?.trim()) {
    throw new EngineError('invalid', 'Reopening needs a reason')
  }
  return reason
}

/** As for a move: an agent may not write over a ticket another machine still holds. */
export function mayReopenUnder(actor: Actor, claim: Claim | null): boolean {
  const anyMachine = actor.kind === 'person' || actor.kind === 'engine'
  return anyMachine || !claim || claim.machineId === actor.machineId
}
