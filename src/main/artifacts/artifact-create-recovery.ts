import { createHash } from 'node:crypto'
import {
  ARTIFACT_RECOVERY_REQUIRED_CODE,
  type ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { artifactWriteBody, type ArtifactWriteBody } from './artifact-cloud-request'
import type { ArtifactCreateIntent } from './artifact-create-intent-store'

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

class PendingArtifactCreateError extends Error {
  readonly code = ARTIFACT_RECOVERY_REQUIRED_CODE
  readonly data?: string

  constructor(confirmation?: string) {
    super(
      confirmation
        ? `An earlier share may be public. Use --recover-pending ${confirmation} to resend the saved version and recover its link. This may publish that version. Use --discard-pending ${confirmation} to abandon recovery and share the revision. Check "orca artifacts list" for earlier links that may still be live.`
        : 'The pending share changed. Check the current link and retry without the old confirmation.'
    )
    this.data = confirmation
  }
}

// Run inside the source queue so another operation cannot consume the intent between check and use.
export function selectPendingCreate(
  pending: ArtifactCreateIntent | null,
  request: ArtifactWriteRequest
): 'normal' | 'recover' | 'discard' {
  const { recoverPendingCreate: recover, discardPendingCreate: discard } = request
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
        pending.sourceKey,
        pending.scope,
        pending.idempotencyKey,
        pending.body,
        revised
      ])
    )
    .digest('hex')
  if (recover === undefined && discard === undefined) {
    throw new PendingArtifactCreateError(confirmation)
  }
  if ((recover !== undefined && discard !== undefined) || (recover ?? discard) !== confirmation) {
    throw new PendingArtifactCreateError()
  }
  return recover ? 'recover' : 'discard'
}
