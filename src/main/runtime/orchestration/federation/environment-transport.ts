import { createHash } from 'node:crypto'
import { fingerprintAuthenticatedPairingCredential } from '../../rpc/server/pairing/device-principal'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { UnsentRequestError } from './unsent-request-error'
import type {
  RuntimeRequestGuard,
  RuntimeRequestPreparation,
  RuntimeOrchestrationEnvelope,
  RuntimeRpcResponse
} from '#shared/remote-runtime/rpc/runtime-rpc-envelope'

export type OrchestrationWorkerServer = {
  environmentId: string
  name: string
  peerFingerprint: string
  homePeerFingerprint?: string
  pairingRevision?: number
  /** The host of an agent shared with this computer, reached over its share as a paired server. */
  sharedHost?: true
}

/** Callers that already proved the contract, or that pin the pairing generation they resolved against. */
export type OrchestrationEnvironmentCallOptions = {
  prepareRequest?: RuntimeRequestPreparation
  prepareGuard?: RuntimeRequestGuard
  contractVerified?: boolean
  /** Send a mutation only to a runtime that just reported this capability; otherwise throw `refusal`, unsent. */
  requires?: { capability: RuntimeCapability; refusal: UnsentRequestError }
  expectedEnvironmentPairingRevision?: number
  /** Probe a server for a read without making it an active status/connection owner. */
  observeOnly?: true
  signal?: AbortSignal
  /** Only send if this host already has a ready connection; never wake an idle or disconnected server. */
  readyOnly?: boolean
  /** A phone's request: a phone decides for itself how old a server may be. */
  relayed?: true
}

export type OrchestrationEnvironmentSendOptions = {
  prepareRequest?: RuntimeRequestPreparation
  prepareGuard?: RuntimeRequestGuard
  /** Send only to this host incarnation; any other answers runtime_environment_changed before sending. */
  expectedRuntimeId?: string
  observeOnly?: true
  signal?: AbortSignal
  /** Only send if this host already has a ready connection; never wake an idle or disconnected server. */
  readyOnly?: boolean
  /** A phone's request: a phone decides for itself how old a server may be. */
  relayed?: true
}

export type OrchestrationEnvironmentTransport = {
  resolve(selector: string): OrchestrationWorkerServer | Promise<OrchestrationWorkerServer>
  /** Every server paired to this host, and every shared agent's host, by id and name. */
  list?(): Promise<readonly { environmentId: string; name: string }[]>
  /** False once the server is removed from this host, so its relays stop instead of retrying forever. */
  hasEnvironment?(environmentId: string): boolean | Promise<boolean>
  call(
    selector: string,
    method: string,
    params: unknown,
    timeoutMs?: number,
    envelope?: RuntimeOrchestrationEnvelope,
    expectedEnvironmentPairingRevision?: number,
    send?: OrchestrationEnvironmentSendOptions
  ): Promise<RuntimeRpcResponse<unknown>>
  /** Fires when a server's status turns verified, so backed-off relays retry at once. */
  onEnvironmentVerified?(listener: (environmentId: string) => void): () => void
  /** Fires each time a connection to a server becomes ready, so work that only goes out on a ready
   *  connection starts then. */
  onEnvironmentReady?(listener: (environmentId: string) => void): () => void
  /** Fires when a paired server is removed, so cached verification state is released immediately. */
  onEnvironmentRemoved?(listener: (environmentId: string) => void): () => void
}

export function fingerprintOrchestrationPeer(publicKeyB64: string): string {
  return createHash('sha256').update(Buffer.from(publicKeyB64, 'base64')).digest('base64url')
}

/** How a home names a paired runtime and itself; the runtime derives the same pair from its own
 *  pairing key and from the home's credential when it authenticates the home's socket. */
export function pairedOrchestrationPeers(
  hostPublicKeyB64: string,
  deviceToken: string,
  { share = false }: { share?: boolean } = {}
) {
  const host = fingerprintOrchestrationPeer(hostPublicKeyB64)
  const homePeerFingerprint = fingerprintAuthenticatedPairingCredential(deviceToken)
  return {
    // A share is a pairing of its own: two agents shared from one computer are two servers here.
    peerFingerprint: share
      ? createHash('sha256').update(`${host}\0${homePeerFingerprint}`).digest('base64url')
      : host,
    homePeerFingerprint
  }
}
