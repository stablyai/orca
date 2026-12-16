import type { MobileAccessVerifier } from '../../../../src/shared/remote-runtime/relay/client/paired-e2ee-v2-physical-channel'
import { isManagedSignInRequired, requestEnterpriseSignIn } from '../../enterprise/access-events'
import {
  getEnterpriseProof,
  hasEnterpriseIdentity,
  verifyEnterpriseHostProof
} from '../../enterprise/identity'

export const mobileEnterpriseAccess: MobileAccessVerifier = {
  requiresProof: () => isManagedSignInRequired() || hasEnterpriseIdentity(),
  issueProof: getEnterpriseProof,
  verifyHostProof: verifyEnterpriseHostProof,
  requestSignIn: requestEnterpriseSignIn
}
