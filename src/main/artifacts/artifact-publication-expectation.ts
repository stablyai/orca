import { createHash } from 'node:crypto'
import type { ArtifactAuthContext } from './artifact-cloud-auth-context'
import type { ArtifactWriteRequest } from '../../shared/artifacts/artifacts'
import {
  artifactWriteBody,
  artifactWriteBodiesMatch,
  type ArtifactWriteBody
} from './artifact-cloud-request'

export function artifactPublicationScopeKey(
  auth: Pick<ArtifactAuthContext, 'profileId' | 'scope'>
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        auth.profileId,
        auth.scope.cloudUserId,
        auth.scope.cloudProfileId,
        auth.scope.cloudOrganizationId,
        auth.scope.apiOrigin
      ])
    )
    .digest('hex')
}

export const artifactPublicationChanged = () => new Error('artifact_publication_changed')

export function assertArtifactPublicationExpected(
  request: ArtifactWriteRequest,
  record: { shareUrl: string } | null,
  pending?: ArtifactWriteBody
): void {
  if (request.expectedShareUrl === undefined) {
    return
  }
  if (request.expectedShareUrl !== (record?.shareUrl ?? null)) {
    throw artifactPublicationChanged()
  }
  if (
    pending &&
    request.expectedShareUrl === null &&
    !artifactWriteBodiesMatch(pending, artifactWriteBody(request))
  ) {
    throw artifactPublicationChanged()
  }
}

export function assertArtifactPublicationScope(
  expected: string | undefined,
  auth: Pick<ArtifactAuthContext, 'profileId' | 'scope'>
): void {
  if (expected !== undefined && expected !== artifactPublicationScopeKey(auth)) {
    throw new Error('artifact_publication_scope_changed')
  }
}

export function hasArtifactPublicationExpectation(request: ArtifactWriteRequest): boolean {
  return request.expectedScopeKey !== undefined || request.expectedShareUrl !== undefined
}
