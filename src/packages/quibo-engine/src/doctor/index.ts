import { callOperation } from '../api/operations'
import type { Actor, Doctor, DoctorAgent, DoctorEngine, EngineContext, Finding } from '../contracts'

const DOCTOR: Actor = { kind: 'doctor', memberId: null, machineId: null, role: 'viewer' }
const RECORDER: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

/** Runs one doctor per unclear case and records what it says; it never touches ticket state. */
export function createDoctor(context: EngineContext, agent: DoctorAgent): Doctor {
  const running = new Set<Promise<void>>()
  const abort = new AbortController()
  const engine: DoctorEngine = (method, args) => callOperation(context, DOCTOR, method, args)

  /** False when this case already had a doctor, or the ticket has one at work. */
  async function claim({ ticketId, key }: Finding): Promise<boolean> {
    const rows = await context.db.query(
      `INSERT INTO doctor_runs (ticket_id, case_key, state, started_at)
       VALUES ($1, $2, 'running', $3) ON CONFLICT DO NOTHING RETURNING ticket_id`,
      [ticketId, key, context.clock.now()]
    )
    return rows.length > 0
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
        `Doctor diagnosis (${finding.kind})\n\n${diagnosis}\n\nProposed action: ${proposal}`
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
