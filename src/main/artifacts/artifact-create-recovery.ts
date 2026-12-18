import { createHash } from 'node:crypto'
import {
  ARTIFACT_RECOVERY_REQUIRED_CODE,
  type ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import { artifactWriteBody, type ArtifactWriteBody } from './artifact-cloud-request'
import type { ArtifactCreateIntent } from './artifact-create-intent-store'

export function discardsCreateIntent(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    ![408, 409, 425, 429].includes(error.statusCode)
  )
}

export function artifactWriteBodiesMatch(
  left: ArtifactWriteBody,
  right: ArtifactWriteBody
): boolean {
  return (
    left.content === right.content &&
    left.contentType === right.contentType &&
    left.fileName === right.fileName &&
    left.title === right.title
  )
}

function recoveryMessage(confirmation: string, action: 'share' | 'publish'): string {
  if (action === 'publish') {
    return 'An earlier share may be public. Recover its saved version or discard recovery to publish this revision.'
  }
  return [
    'An earlier share may be public.',
    `Use --recover-pending ${confirmation} to resend the saved version and update that same link with this revision.`,
    'The saved version may be public until the update succeeds.',
    `Use --discard-pending ${confirmation} to abandon recovery and share the revision.`,
    'Check "orca artifacts list" for earlier links that may still be live.'
  ].join(' ')
}

export class PendingArtifactCreateError extends Error {
  readonly code = ARTIFACT_RECOVERY_REQUIRED_CODE
  readonly data?: string

  constructor(confirmation?: string, action?: 'share' | 'publish') {
    super(
      confirmation && action
        ? recoveryMessage(confirmation, action)
        : 'The pending share changed. Check the current link and retry without the old confirmation.'
    )
    this.data = confirmation
  }
}

// Run inside the source queue so another operation cannot consume the intent between check and use.
export function selectPendingCreate(
  pending: ArtifactCreateIntent | null,
  request: ArtifactWriteRequest,
  action: 'share' | 'publish'
): 'normal' | 'recover' | 'discard' {
  const { recoverPendingCreate: recover, discardPendingCreate: discard } = request
  if (request.recoveredSlug !== undefined && (action !== 'publish' || pending)) {
    throw new PendingArtifactCreateError()
  }
  const revised = artifactWriteBody(request)
  if (!pending || artifactWriteBodiesMatch(pending.body, revised)) {
    if (recover !== undefined || discard !== undefined) {
      throw new PendingArtifactCreateError()
    }
    return 'normal'
  }
  const confirmation = createHash('sha256')
    .update(
      JSON.stringify([
        action,
        pending.sourceKey,
        pending.scope,
        pending.idempotencyKey,
        pending.body,
        revised
      ])
    )
    .digest('hex')
  if (recover === undefined && discard === undefined) {
    throw new PendingArtifactCreateError(confirmation, action)
  }
  if ((recover !== undefined && discard !== undefined) || (recover ?? discard) !== confirmation) {
    throw new PendingArtifactCreateError()
  }
  return recover ? 'recover' : 'discard'
}

// A competing share may have finished during desktop review or a session refresh.
export function checkPublishTarget(
  request: ArtifactWriteRequest,
  target: string | null,
  discard?: { target?: string | null }
): void {
  if (request.recoveredSlug !== undefined && request.recoveredSlug !== target) {
    throw new PendingArtifactCreateError()
  }
  if (discard) {
    if (discard.target !== undefined && discard.target !== target) {
      throw new Error('The shared link changed. Check the current link and try again.')
    }
    discard.target = target
  }
}
