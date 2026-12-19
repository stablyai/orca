import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { pairingEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import {
  getRuntimeEnvironmentRevision,
  resolveContinuedRuntimeEnvironmentRevision,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

// A replacement can reuse both the environment ID and its numeric revision.
const scopes = new WeakMap<AbortSignal, number>()
let nextScope = 0

export function captureMcpAppPairing(target: RuntimeClientTarget) {
  if (target.kind !== 'environment') {
    return undefined
  }
  const id = pairingEnvironmentId(target.environmentId.trim())
  const lifetime = runtimeEnvironmentLifetime(id)
  let scope = scopes.get(lifetime.signal)
  if (scope === undefined) {
    scope = ++nextScope
    scopes.set(lifetime.signal, scope)
  }
  return { id, lifetime, scope, revision: getRuntimeEnvironmentRevision(id) }
}

type PairedRow = { pairing: ReturnType<typeof captureMcpAppPairing> }

export function pairingRevision({ pairing }: PairedRow) {
  if (!pairing) {
    return undefined
  }
  // Restored cards can mount before the first catalog publication.
  const original = pairing.revision ?? pairing.lifetime.firstRegistration?.revision
  return resolveContinuedRuntimeEnvironmentRevision(pairing.id, original)
}

export function requirePairing(row: PairedRow): void {
  if (pairingChanged(row)) {
    throw new Error('The app host has changed.')
  }
}

export function pairingOptions(row: PairedRow, signal?: AbortSignal) {
  requirePairing(row)
  const lifetime = row.pairing?.lifetime.signal
  return {
    expectedEnvironmentPairingRevision: pairingRevision(row),
    signal: lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal),
    beforeSend: () => requirePairing(row)
  }
}

export function pairingChanged(row: PairedRow) {
  const { pairing } = row
  return (
    !!pairing &&
    (pairing.lifetime.signal.aborted ||
      pairingRevision(row) !== getRuntimeEnvironmentRevision(pairing.id))
  )
}
