import {
  codexAuthIsFresher,
  codexAuthMatchesSystemDefaultIdentity
} from '../../credentials/codex-auth-identity'
import type { CodexSharedRuntimeAuthProvenanceStatus } from '../runtime-home-service-types'

function readCodexLastRefresh(authJson: string): number | null {
  try {
    const parsed = JSON.parse(authJson) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const value = (parsed as Record<string, unknown>).last_refresh
    if (typeof value === 'number') {
      return Number.isFinite(value) ? value : null
    }
    if (typeof value !== 'string' || !value.trim()) {
      return null
    }
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) ? timestamp : null
  } catch {
    return null
  }
}

function codexAuthIsMonotonicallyFresher(
  candidateAuthJson: string,
  baselineAuthJson: string
): boolean {
  const candidateLastRefresh = readCodexLastRefresh(candidateAuthJson)
  const baselineLastRefresh = readCodexLastRefresh(baselineAuthJson)
  if (candidateLastRefresh !== null || baselineLastRefresh !== null) {
    return (
      candidateLastRefresh !== null &&
      baselineLastRefresh !== null &&
      candidateLastRefresh > baselineLastRefresh
    )
  }
  return codexAuthIsFresher(candidateAuthJson, baselineAuthJson)
}

/** Whether the mirror's login is System default's, and the bytes last known to be mirrored. */
export function resolveSystemDefaultMirrorClaim(
  runtimeAuth: string,
  provenanceStatus: CodexSharedRuntimeAuthProvenanceStatus,
  lastWrittenAuthJson: string | null,
  snapshotAuth: string | null
): { ownershipProven: boolean; mirroredAuthJson: string | null } {
  const provenance = provenanceStatus.kind === 'committed' ? provenanceStatus.provenance : null
  const preProvenanceRuntimeRefreshProven =
    provenanceStatus.kind === 'missing' &&
    snapshotAuth !== null &&
    codexAuthMatchesSystemDefaultIdentity(runtimeAuth, snapshotAuth) &&
    codexAuthIsMonotonicallyFresher(runtimeAuth, snapshotAuth)
  return {
    ownershipProven: provenance?.owner === 'system-default' || preProvenanceRuntimeRefreshProven,
    mirroredAuthJson:
      provenance?.owner === 'system-default'
        ? provenance.authJson
        : provenanceStatus.kind === 'missing'
          ? (lastWrittenAuthJson ?? snapshotAuth)
          : null
  }
}
