import { createHash } from 'node:crypto'
import { sessionDeltaContentHash } from '../../../shared/ai-vault/sync/session-delta-content-hash'
import type { AiVaultListResult } from '../../../shared/ai-vault/contracts/ai-vault-types'

type Checkpoint = NonNullable<AiVaultListResult['sessionIndex']>
const manifests = new Map<
  string,
  { index: Checkpoint; rows: Map<string, { digest: string; position: number }> }
>()

export function conditionalAiVaultListResult(
  result: AiVaultListResult,
  afterFingerprint: string | null | undefined,
  force = false,
  checkpoint?: Checkpoint
): AiVaultListResult {
  if (afterFingerprint === undefined) {
    return result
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
      issues
    })
  )
  const prior = afterFingerprint ? manifests.get(afterFingerprint) : undefined
  const index = result.sessionIndex
  const canPatch =
    !force &&
    prior &&
    checkpoint &&
    index &&
    !result.issues.length &&
    prior.index.fingerprint === checkpoint.fingerprint &&
    prior.index.hostIndex === checkpoint.hostIndex &&
    prior.index.projectIndex === checkpoint.projectIndex &&
    index.project.hostId === checkpoint.project.hostId &&
    index.project.projectId === checkpoint.project.projectId &&
    index.projectIndex >= checkpoint.projectIndex &&
    index.hostIndex >= checkpoint.hostIndex
  const rows = new Map<string, { digest: string; position: number }>()
  const order: number[] = []
  const changed: AiVaultListResult['sessions'] = []
  for (const session of result.sessions) {
    const body = JSON.stringify(session)
    hash.update('\n').update(body)
    if (index && !result.issues.length) {
      const digest = createHash('sha256').update(body).digest('hex')
      rows.set(session.id, { digest, position: rows.size })
      if (canPatch) {
        const old = prior.rows.get(session.id)
        order.push(old?.digest === digest ? old.position : -1)
        if (old?.digest !== digest) {
          changed.push(session)
        }
      }
    }
  }
  const fingerprint = hash.digest('hex')
  if (index && rows.size === result.sessions.length && !result.issues.length) {
    manifests.delete(fingerprint)
    manifests.set(fingerprint, { index, rows })
    if (manifests.size > 16) {
      manifests.delete(manifests.keys().next().value!)
    }
    if (
      canPatch &&
      afterFingerprint &&
      fingerprint !== afterFingerprint &&
      changed.length < rows.size
    ) {
      const contentHash = sessionDeltaContentHash({ ...result, fingerprint }, (body) =>
        createHash('sha256').update(body).digest('hex')
      )
      if (!contentHash) {
        return { ...result, fingerprint }
      }
      return {
        ...result,
        sessions: changed,
        fingerprint,
        sessionDelta: {
          base: afterFingerprint,
          order,
          contentHash,
          orderHash: createHash('sha256')
            .update(JSON.stringify(result.sessions.map((row) => row.id)))
            .digest('hex')
        }
      }
    }
  }
  return !force && afterFingerprint === fingerprint
    ? {
        sessions: [],
        issues: [],
        scannedAt: result.scannedAt,
        fingerprint,
        unchanged: true,
        ...(result.sessionIndex ? { sessionIndex: result.sessionIndex } : {})
      }
    : { ...result, fingerprint }
}
