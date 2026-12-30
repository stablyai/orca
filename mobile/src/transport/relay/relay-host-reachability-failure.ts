import { RelayOuterError } from '../../../../src/shared/remote-runtime/relay/client/relay-e2ee-link'
import { isHostAttachTimeout } from '../../../../src/shared/remote-runtime/relay/client/relay-host-offline-streak'
import { isExplicitCredentialRejection } from './relay-credential-eligibility'
import { RelayDirectorHttpError } from '../../../../src/shared/remote-runtime/relay/client/relay-director-resolve'
import {
  relayHostReachabilityForCloseCode,
  type RelayHostReachability
} from './relay-host-reachability'

// A director 401 explicitly refuses the credential before the cell is reached.
export function relayHostReachabilityForFailure(error: Error | null): RelayHostReachability {
  if (isHostAttachTimeout(error)) {
    return 'host-unresponsive'
  }
  if (error instanceof RelayOuterError) {
    return relayHostReachabilityForCloseCode(error.code, isExplicitCredentialRejection(error))
  }
  if (error instanceof RelayDirectorHttpError && error.status === 401) {
    return 'credential-refused'
  }
  return 'connecting'
}
