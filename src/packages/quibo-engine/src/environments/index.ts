import { randomUUID } from 'node:crypto'
import type { Queryable } from '../contracts'
import { open, seal } from './vault-crypto'

export { parseVaultKey } from './vault-crypto'

export type EnvironmentAccess = 'read-write' | 'read-only' | 'approval-writes'
export type ConnectionKind = 'whop' | 'hubspot' | 'db' | 'notion' | 'github'

export type RunEnvironment = {
  environment: string
  access: EnvironmentAccess
  connections: { kind: ConnectionKind; scope: 'org' | 'user' }[]
  /** Only this environment's secrets, ready to become the agent's process environment. */
  secrets: Record<string, string>
}

export type StepScope = {
  ticketId: string
  claimNumber: number
  stepIndex: number
  stepName: string
  /** Whose own tokens override the org's. */
  memberId: string | null
}

export type EnvironmentService = {
  createEnvironment: (name: string, access: EnvironmentAccess) => Promise<string>
  addConnection: (environmentId: string, kind: ConnectionKind, ownerId?: string) => Promise<string>
  putSecret: (input: {
    environmentId: string
    name: string
    value: string
    connectionId?: string
    ownerId?: string
  }) => Promise<void>
  useForStep: (stepName: string, environmentId: string) => Promise<void>
  /** Null when the step has no environment: such a step receives no secrets at all. */
  resolveForStep: (scope: StepScope) => Promise<RunEnvironment | null>
}

type SecretRow = { name: string; ciphertext: Buffer; owner_id: string | null }

export function createEnvironmentService(db: Queryable, vaultKey: Buffer): EnvironmentService {
  return {
    async createEnvironment(name, access) {
      const id = randomUUID()
      await db.query('INSERT INTO environments (id, name, access) VALUES ($1, $2, $3)', [
        id,
        name,
        access
      ])
      return id
    },
    async addConnection(environmentId, kind, ownerId) {
      const id = randomUUID()
      await db.query(
        'INSERT INTO connections (id, environment_id, kind, owner_id) VALUES ($1, $2, $3, $4)',
        [id, environmentId, kind, ownerId ?? null]
      )
      return id
    },
    async putSecret({ environmentId, name, value, connectionId, ownerId }) {
      await db.query(
        `INSERT INTO vault_secrets (id, environment_id, connection_id, owner_id, name, ciphertext)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (environment_id, name, coalesce(owner_id, ''))
         DO UPDATE SET ciphertext = excluded.ciphertext, updated_at = now()`,
        [
          randomUUID(),
          environmentId,
          connectionId ?? null,
          ownerId ?? null,
          name,
          seal(vaultKey, value)
        ]
      )
    },
    async useForStep(stepName, environmentId) {
      await db.query(
        `INSERT INTO phase_environments (step_name, environment_id) VALUES ($1, $2)
         ON CONFLICT (step_name) DO UPDATE SET environment_id = excluded.environment_id`,
        [stepName, environmentId]
      )
    },
    async resolveForStep(scope) {
      const [environment] = await db.query<{ id: string; name: string; access: EnvironmentAccess }>(
        `SELECT e.id, e.name, e.access FROM phase_environments p
         JOIN environments e ON e.id = p.environment_id WHERE p.step_name = $1`,
        [scope.stepName]
      )
      if (!environment) {
        return null
      }
      // The environment id in every WHERE is the whole scoping boundary.
      const rows = await db.query<SecretRow>(
        `SELECT name, ciphertext, owner_id FROM vault_secrets
         WHERE environment_id = $1 AND (owner_id IS NULL OR owner_id = $2)`,
        [environment.id, scope.memberId]
      )
      const secrets: Record<string, string> = {}
      // Org rows first, so the member's own token wins.
      for (const row of rows.toSorted(
        (a, b) => Number(a.owner_id !== null) - Number(b.owner_id !== null)
      )) {
        secrets[row.name] = open(vaultKey, row.ciphertext)
      }
      const connectionRows = await db.query<{ kind: ConnectionKind; owner_id: string | null }>(
        `SELECT kind, owner_id FROM connections
         WHERE environment_id = $1 AND (owner_id IS NULL OR owner_id = $2) ORDER BY kind, owner_id`,
        [environment.id, scope.memberId]
      )
      const own = new Set(connectionRows.filter((c) => c.owner_id !== null).map((c) => c.kind))
      const connections = connectionRows
        .filter((c) => c.owner_id !== null || !own.has(c.kind))
        .map((c) => ({
          kind: c.kind,
          scope: c.owner_id === null ? ('org' as const) : ('user' as const)
        }))
      await db.query(
        `INSERT INTO run_environments
           (ticket_id, claim_number, step_index, environment, access, connections, secret_names)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
        [
          scope.ticketId,
          scope.claimNumber,
          scope.stepIndex,
          environment.name,
          environment.access,
          JSON.stringify(connections),
          Object.keys(secrets).toSorted()
        ]
      )
      return { environment: environment.name, access: environment.access, connections, secrets }
    }
  }
}
