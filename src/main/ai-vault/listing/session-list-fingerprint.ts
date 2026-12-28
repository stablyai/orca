import { createHash, randomUUID } from 'node:crypto'
import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'

// The RPC builds its reply immediately after reading chat ownership. A slow file scan
// can reach that read after a later request. Compare only within one host process.
const projectionInstance = randomUUID()
let projectionSequence = 0

export function conditionalAiVaultListResult(
  result: AiVaultListResult,
  afterFingerprint: string | null | undefined,
  force = false
): AiVaultListResult {
  const chatProjection = { instance: projectionInstance, sequence: ++projectionSequence }
  if (afterFingerprint === undefined) {
    return { ...result, chatProjection }
  }
  // Why not the scan id, time or issue wording: they change on every scan, so hashing them would
  // answer an unchanged history as changed. Which issues there are (kind, agent, path) still
  // counts, so a new or cleared error reaches clients that reuse an unchanged body.
  const issues = result.issues.map(({ kind, agent, path }) => [kind ?? 'error', agent, path])
  // Hashed a session at a time: one string of a whole history can exhaust main's heap.
  const hash = createHash('sha256').update(
    JSON.stringify({
      ...result,
      sessions: undefined,
      scannedAt: undefined,
      scanId: undefined,
      chatProjection: undefined,
      issues
    })
  )
  for (const session of result.sessions) {
    hash.update('\n').update(JSON.stringify(session))
  }
  const fingerprint = hash.digest('hex')
  return !force && afterFingerprint === fingerprint
    ? {
        sessions: [],
        issues: [],
        scannedAt: result.scannedAt,
        fingerprint,
        unchanged: true,
        chatProjection
      }
    : { ...result, fingerprint, chatProjection }
}
