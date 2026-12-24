import { createHash } from 'node:crypto'
import type { Authenticator, EngineContext, Machine, Role } from '../contracts'

type TokenRow = {
  id: string
  owner_id: string
  owner_role: Role
  kind: Machine['kind']
  run_agents: boolean
  machine_only: boolean
}

// Tokens are 256 random bits, so a fast unsalted hash cannot be guessed back.
export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export function createAuthenticator(context: EngineContext): Authenticator {
  return {
    async authenticate(token) {
      const [row] = await context.db.query<TokenRow>(
        `SELECT m.id, m.owner_id, m.kind, m.run_agents, o.role AS owner_role, t.machine_only FROM machine_tokens t
         JOIN machines m ON m.id = t.machine_id AND m.removed_at IS NULL
         JOIN members o ON o.id = m.owner_id AND o.removed_at IS NULL
         WHERE t.token_hash = $1`,
        [hashToken(token)]
      )
      if (!row) {
        return null
      }
      // Agents can read a runner's token, so only a direct-only computer speaks for a person.
      const person =
        row.kind === 'computer' &&
        !row.run_agents &&
        !row.machine_only &&
        row.owner_role !== 'cloud-runner'
      return {
        kind: person ? 'person' : 'machine',
        memberId: row.owner_id,
        machineId: row.id,
        role: row.owner_role
      }
    }
  }
}
