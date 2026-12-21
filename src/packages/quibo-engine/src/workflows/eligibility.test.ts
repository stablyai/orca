import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  PINNED_OFFLINE_ESCALATION_MS,
  TEST_DSN_ENV,
  type Actor,
  type EngineContext,
  type Machine,
  type Ticket
} from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createWorkflowService } from '.'

const NOW = new Date('2026-03-01T12:00:00.000Z')
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString()

const owner: Actor = { kind: 'person', memberId: 'm1', machineId: null, role: 'owner' }

const laptop: Machine = {
  id: 'laptop',
  ownerId: 'm1',
  name: 'laptop',
  kind: 'computer',
  runAgents: true,
  lastSeenAt: ago(0),
  version: '1',
  secretNames: [],
  blockedReason: null,
  maxConcurrent: null
}

const ticket: Ticket = {
  id: 't1',
  number: 1,
  projectId: 'p1',
  title: 'x',
  body: '',
  status: 'open',
  priority: 0,
  version: 1,
  workflowName: 'pinned',
  reason: null,
  createdAt: ago(0),
  updatedAt: ago(0)
}

describe.skipIf(!process.env[TEST_DSN_ENV])('runner rules', () => {
  let temp: TemporaryDatabase
  let context: EngineContext

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the service reads only these members.
    context = {
      db: temp.db,
      clock: { now: () => NOW },
      events: { append: async () => undefined }
    } as unknown as EngineContext
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('m1', 'o', 'owner')`)
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p1', 'p')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('laptop', 'm1', 'laptop', 'computer', true, $1),
              ('mini', 'm1', 'mini', 'computer', true, $1)`,
      [NOW]
    )
    await createWorkflowService(context).save(owner, {
      name: 'pinned',
      steps: [],
      runner: { kind: 'machine', machineId: 'mini' },
      requiredSecrets: []
    })
    await temp.db.query(
      `INSERT INTO tickets (id, project_id, title, workflow_name) VALUES ('t1', 'p1', 'x', 'pinned')`
    )
  })

  afterAll(async () => {
    await temp.drop()
  })

  const miniSeen = async (msAgo: number): Promise<string> => {
    await temp.db.query(`UPDATE machines SET last_seen_at = $1 WHERE id = 'mini'`, [ago(msAgo)])
    const result = await createWorkflowService(context).eligibility(owner, ticket, laptop)
    return result.kind
  }

  it('escalates a pinned offline machine only after 30 minutes, then honours one allowance', async () => {
    expect(await miniSeen(PINNED_OFFLINE_ESCALATION_MS - 1000)).toBe('waiting')
    expect(await miniSeen(PINNED_OFFLINE_ESCALATION_MS)).toBe('needs-owner')

    await temp.db.query(
      `INSERT INTO machine_allowances (ticket_id, machine_id, allowed_by) VALUES ('t1', 'laptop', 'm1')`
    )
    expect(await miniSeen(PINNED_OFFLINE_ESCALATION_MS)).toBe('eligible')
    await temp.db.query(`UPDATE machine_allowances SET used_at = now()`)
    expect(await miniSeen(PINNED_OFFLINE_ESCALATION_MS)).toBe('needs-owner')
  })

  it('refuses runner-rule changes from agents and members', async () => {
    const service = createWorkflowService(context)
    for (const actor of [
      { ...owner, kind: 'agent' as const },
      { ...owner, role: 'member' as const }
    ]) {
      await expect(service.setOverride(actor, 't1', { kind: 'any' })).rejects.toMatchObject({
        code: 'forbidden'
      })
    }
  })
})
