import type { PairedRuntimeConnection } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { RemoteRuntimeCompatGate } from './remote-runtime-compat-gate'

// Remote-only graphs load on first use: every local CLI call is a fresh process that pays for each file it loads.

export function remoteCompatGateLoader(
  userDataPath: string,
  environmentSelector: string | null
): () => Promise<RemoteRuntimeCompatGate> {
  let gate: Promise<RemoteRuntimeCompatGate> | undefined
  return () =>
    (gate ??= import('./remote-runtime-compat-gate.js').then(
      ({ RemoteRuntimeCompatGate }) =>
        new RemoteRuntimeCompatGate(userDataPath, environmentSelector)
    ))
}

export async function resolveRemoteConnectionOnDemand(
  userDataPath: string,
  pairingCode: string | null,
  environmentSelector: string | null
): Promise<PairedRuntimeConnection | null> {
  const { resolveRemoteConnection } = await import('../pairing/runtime-remote-pairing.js')
  return await resolveRemoteConnection(userDataPath, pairingCode, environmentSelector)
}

export async function recordRemoteEnvironmentUsage(
  userDataPath: string,
  environmentSelector: string,
  runtimeId: string
): Promise<void> {
  const { recordRuntimeEnvironmentUsage } =
    await import('../../../shared/remote-runtime/host-store/runtime-environment-usage-record.js')
  recordRuntimeEnvironmentUsage(userDataPath, environmentSelector, { runtimeId })
}
