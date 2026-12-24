import { createPublicKey, verify } from 'node:crypto'
import { z } from 'zod'
import { EngineError, type Id, type Queryable } from '../contracts'

/** Long enough for a slow computer, too short to keep a proof for later. */
const PROOF_VALID_MS = 60_000

export const ownerProofSchema = z.object({
  issuedAt: z.iso.datetime(),
  signature: z.string().max(200)
})

/** Exactly what the app signs, so a proof fits one computer and this one action. */
export const runAgentsOffStatement = (machineId: Id, issuedAt: string): Buffer =>
  Buffer.from(JSON.stringify(['quibo-run-agents-off', 1, machineId, issuedAt]))

/** Ed25519 only, as base64 SPKI. */
function readPublicKey(value: string) {
  try {
    const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' })
    if (key.asymmetricKeyType === 'ed25519') {
      return key
    }
  } catch {
    // Same answer as for another kind of key.
  }
  throw new EngineError('invalid', 'Not a valid owner key')
}

export async function saveOwnerKey(db: Queryable, machineId: Id, publicKey: string): Promise<void> {
  readPublicKey(publicKey)
  await db.query(
    `INSERT INTO machine_owner_keys (machine_id, public_key) VALUES ($1, $2)
     ON CONFLICT (machine_id) DO UPDATE SET public_key = EXCLUDED.public_key, last_proof_at = NULL`,
    [machineId, publicKey]
  )
}

/** Throws unless the owner's key signed this, just now and for the first time. */
export async function useOwnerProof(
  tx: Queryable,
  machineId: Id,
  { issuedAt, signature }: z.infer<typeof ownerProofSchema>,
  now: Date
): Promise<void> {
  const [row] = await tx.query<{ public_key: string; last_proof_at: Date | null }>(
    'SELECT public_key, last_proof_at FROM machine_owner_keys WHERE machine_id = $1 FOR UPDATE',
    [machineId]
  )
  const at = Date.parse(issuedAt)
  const fresh =
    Math.abs(now.getTime() - at) <= PROOF_VALID_MS && at > (row?.last_proof_at?.getTime() ?? 0)
  const signed =
    row &&
    verify(
      null,
      runAgentsOffStatement(machineId, issuedAt),
      readPublicKey(row.public_key),
      Buffer.from(signature, 'base64')
    )
  if (!fresh || !signed) {
    throw new EngineError('forbidden', 'The owner of this computer did not confirm this')
  }
  await tx.query('UPDATE machine_owner_keys SET last_proof_at = $2 WHERE machine_id = $1', [
    machineId,
    new Date(at)
  ])
}
