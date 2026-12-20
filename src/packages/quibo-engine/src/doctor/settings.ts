import { z } from 'zod'
import { EngineError, type DoctorSettingsService, type EngineContext } from '../contracts'
import { forbid } from '../tickets/access'
import { configuredDoctorLimits, storedDoctorLimits } from './limits'

const limitsSchema = z.strictObject({
  maxConcurrent: z.number().int().min(0).max(100),
  maxPerWindow: z.number().int().min(0).max(10_000),
  windowMinutes: z.number().int().min(1).max(10_080)
})

export function createDoctorSettings(context: EngineContext): DoctorSettingsService {
  const configured = configuredDoctorLimits(context.config.options.doctor)
  return {
    limits: () => storedDoctorLimits(context.db, configured),

    async setLimits(actor, input) {
      const manager = actor.role === 'owner' || actor.role === 'admin'
      // A runner or agent token must not be able to raise the cap on its own diagnoses.
      if (!manager || (actor.kind !== 'person' && actor.kind !== 'engine')) {
        forbid("Only an owner or admin can change the doctor's cap")
      }
      const parsed = limitsSchema.safeParse(input)
      if (!parsed.success) {
        throw new EngineError('invalid', z.prettifyError(parsed.error))
      }
      const limits = parsed.data
      return context.db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO doctor_settings (max_concurrent, max_per_window, window_minutes)
           VALUES ($1, $2, $3)
           ON CONFLICT (singleton) DO UPDATE SET max_concurrent = excluded.max_concurrent,
             max_per_window = excluded.max_per_window,
             window_minutes = excluded.window_minutes`,
          [limits.maxConcurrent, limits.maxPerWindow, limits.windowMinutes]
        )
        await context.events.append(tx, {
          ticketId: null,
          author: actor,
          type: 'doctor.limits-set',
          data: limits
        })
        return limits
      })
    }
  }
}
