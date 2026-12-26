import { SignJWT } from 'jose'
import { ASSIGNMENT_LEASE_AUDIENCE, assignmentLeaseKeyId } from '../assignment/assignment-lease.js'
import type { RelayAssignment } from '../assignment/assignment-types.js'
import type { RelayConfig } from '../config.js'

export function createAssignmentLeaseSigner(config: RelayConfig) {
  const kid = assignmentLeaseKeyId(config.assignmentSigningKey)
  return async (
    identity: { userId: string; relayHostId: string },
    assignment: RelayAssignment
  ): Promise<string> =>
    await new SignJWT({
      purpose: 'cell-assignment',
      cellId: assignment.cellId,
      cellUrl: assignment.cellUrl,
      assignmentEpoch: assignment.assignmentEpoch,
      relayHostId: identity.relayHostId
    })
      .setProtectedHeader({ alg: 'HS256', kid })
      .setIssuer(config.publicUrl)
      .setAudience(ASSIGNMENT_LEASE_AUDIENCE)
      .setSubject(identity.userId)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(config.assignmentSigningKey)
}
