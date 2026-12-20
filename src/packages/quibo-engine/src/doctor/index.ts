import { callOperation } from '../api/operations'
import type { Actor, Doctor, DoctorAgent, DoctorEngine, EngineContext, Finding } from '../contracts'
import { stripControls } from '../tickets/access'
import { configuredDoctorLimits, doctorRefusal, storedDoctorLimits } from './limits'

const DOCTOR: Actor = { kind: 'doctor', memberId: null, machineId: null, role: 'viewer' }
const RECORDER: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

/** Runs one doctor per unclear case and records what it says; it never touches ticket state. */
export function createDoctor(context: EngineContext, agent: DoctorAgent): Doctor {
  const configured = configuredDoctorLimits(context.config.options.doctor)
  const running = new Set<Promise<void>>()
  const abort = new AbortController()
  const engine: DoctorEngine = (method, args) => callOperation(context, DOCTOR, method, args)

  /** False when this case already had a doctor, the ticket has one at work, or a cap is reached. */
  async function claim({ ticketId, kind, key }: Finding): Promise<boolean> {
    const now = context.clock.now()
    const outcome = await context.db.transaction(async (tx) => {
      // Why: the caps span tickets, so counting and recording must not interleave.
      await tx.query(`SELECT pg_advisory_xact_lock(hashtext('quibo-engine:doctor'))`)
      const taken = await tx.query(
        `SELECT 1 FROM doctor_runs
         WHERE ticket_id = $1 AND (case_key = $2 OR state = 'running')`,
        [ticketId, key]
      )
      if (taken.length > 0) {
        return { claimed: false, refused: null }
      }
      const refused = await doctorRefusal(tx, await storedDoctorLimits(tx, configured), now)
      await tx.query(
        `INSERT INTO doctor_runs (ticket_id, case_key, state, started_at)
         VALUES ($1, $2, $3, $4)`,
        [ticketId, key, refused ? 'refused' : 'running', now]
      )
      if (refused) {
        await context.events.append(tx, {
          ticketId,
          author: RECORDER,
          type: 'doctor.refused',
          data: { kind, key, reason: refused }
        })
      }
      return { claimed: !refused, refused }
    })
    if (outcome.refused) {
      await context.tickets.comment(
        RECORDER,
        ticketId,
        `Doctor not run (${kind}): ${outcome.refused}. This case needs you.`
      )
    }
    return outcome.claimed
  }

  async function close(
    { ticketId, kind, key }: Finding,
    state: 'reported' | 'failed',
    data: Record<string, unknown>
  ): Promise<void> {
    await context.db.transaction(async (tx) => {
      await tx.query('UPDATE doctor_runs SET state = $3 WHERE ticket_id = $1 AND case_key = $2', [
        ticketId,
        key,
        state
      ])
      await context.events.append(tx, {
        ticketId,
        author: RECORDER,
        type: `doctor.${state}`,
        data: { kind, key, ...data }
      })
    })
  }

  async function run(finding: Finding): Promise<void> {
    try {
      const { diagnosis, proposal } = await agent.diagnose(finding, engine, abort.signal)
      await context.tickets.comment(
        RECORDER,
        finding.ticketId,
        stripControls(
          `Doctor diagnosis (${finding.kind})\n\n${diagnosis}\n\nProposed action: ${proposal}`
        )
      )
      await close(finding, 'reported', { diagnosis, proposal })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await close(finding, 'failed', { error: reason })
    }
  }

  return {
    // Why not awaited: the reconciler waits for this hook, and a diagnosis takes minutes.
    async onUnclearCase(finding) {
      if (abort.signal.aborted || !(await claim(finding))) {
        return
      }
      const task: Promise<void> = run(finding)
        .catch((error: unknown) => console.error('doctor: could not record a run', error))
        .finally(() => running.delete(task))
      running.add(task)
    },
    async start() {
      await context.db.query(`UPDATE doctor_runs SET state = 'failed' WHERE state = 'running'`)
    },
    async stop() {
      abort.abort()
      await Promise.all(running)
    }
  }
}
