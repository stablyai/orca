import { createHash } from 'node:crypto'
import {
  ARTIFACT_RECOVERY_REQUIRED_CODE,
  type ArtifactListItem,
  type ArtifactPublishResult,
  type ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import {
  artifactRequest,
  type ArtifactWriteBody,
  artifactWriteBody
} from './artifact-cloud-request'
import type { ArtifactAuthContext } from './artifact-cloud-auth-context'
import {
  type ArtifactCreateIntent,
  getArtifactCreateIntent,
  getOrCreateArtifactCreateIntent,
  removeArtifactCreateIntent
} from './artifact-create-intent-store'
import {
  getArtifactShareRecord,
  refreshArtifactShareRecordExpiration,
  removeArtifactShareRecords,
  saveArtifactShareRecord
} from './artifact-share-record-store'

type ArtifactCreateResponse = ArtifactListItem & { editToken: string }

type ArtifactCreateOutcome = {
  intent: ArtifactCreateIntent
  result: ArtifactPublishResult
}

function artifactWriteBodiesMatch(left: ArtifactWriteBody, right: ArtifactWriteBody): boolean {
  return (
    left.content === right.content &&
    left.contentType === right.contentType &&
    left.fileName === right.fileName &&
    left.title === right.title
  )
}

class PendingArtifactCreateError extends Error {
  readonly code = ARTIFACT_RECOVERY_REQUIRED_CODE
  readonly data: string

  constructor(confirmation: string) {
    super(
      `An earlier share may already be public. Retry its original content to recover the link, or check "orca artifacts list" and revoke it if needed. To discard recovery and share this revision, add --discard-pending ${confirmation}`
    )
    this.data = confirmation
  }
}

function discardsCreateIntent(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    ![408, 409, 425, 429].includes(error.statusCode)
  )
}

function artifactOperationQueueKey(
  kind: 'source' | 'slug',
  auth: Pick<ArtifactAuthContext, 'profileId' | 'scope'>,
  identity: string
): string {
  return JSON.stringify([
    kind,
    auth.profileId,
    auth.scope.cloudUserId,
    auth.scope.cloudProfileId,
    auth.scope.cloudOrganizationId,
    auth.scope.apiOrigin,
    identity
  ])
}

export class ArtifactPublisher {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(private readonly userDataPath: string) {}

  async share(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactAuthContext,
    idempotencyKey: string
  ): Promise<ArtifactListItem> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      const pending = await this.matchingIntent(request, auth)
      const created = await this.create(request, token, apiUrl, auth, idempotencyKey, pending)
      await this.removeCreateIntent(request, auth, created.intent)
      return created.result.item
    })
  }

  publish(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactAuthContext,
    idempotencyKey: string
  ): Promise<ArtifactPublishResult> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      const pending = await this.matchingIntent(request, auth)
      if (pending) {
        const created = await this.create(request, token, apiUrl, auth, idempotencyKey, pending)
        await this.removeCreateIntent(request, auth, created.intent)
        return created.result
      }
      const record = await getArtifactShareRecord(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope
      )
      if (record) {
        try {
          const item = await this.updateExisting(request, token, apiUrl, auth, record)
          return { change: 'updated', item }
        } catch (error) {
          if (!(error instanceof OrcaCloudRequestError) || error.statusCode !== 404) {
            throw error
          }
          await removeArtifactShareRecords(
            auth.profileId,
            this.userDataPath,
            auth.scope,
            { sourceKey: request.sourceKey, slug: record.slug },
            auth.assertCurrent
          )
        }
      }
      const created = await this.create(request, token, apiUrl, auth, idempotencyKey, null)
      await this.removeCreateIntent(request, auth, created.intent)
      return created.result
    })
  }

  runForSource<T>(
    sourceKey: string,
    auth: Pick<ArtifactAuthContext, 'profileId' | 'scope'>,
    operation: () => Promise<T>
  ): Promise<T> {
    return this.runSerialized(artifactOperationQueueKey('source', auth, sourceKey), operation)
  }

  runForSlug<T>(
    slug: string,
    auth: Pick<ArtifactAuthContext, 'profileId' | 'scope'>,
    operation: () => Promise<T>
  ): Promise<T> {
    return this.runSerialized(artifactOperationQueueKey('slug', auth, slug), operation)
  }

  private updateExisting(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactAuthContext,
    record: { slug: string; editToken: string }
  ): Promise<ArtifactListItem> {
    return this.runForSlug(record.slug, auth, async () => {
      auth.assertCanSend()
      const item = await artifactRequest<ArtifactListItem>(apiUrl, token, `/${record.slug}`, {
        method: 'PUT',
        editToken: record.editToken,
        body: artifactWriteBody(request),
        rateLimitReplay: auth.rateLimitReplay
      })
      await refreshArtifactShareRecordExpiration(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope,
        record,
        item.artifact.expiresAt,
        auth.assertCurrent
      )
      return item
    })
  }

  private async matchingIntent(request: ArtifactWriteRequest, auth: ArtifactAuthContext) {
    const pending = await getArtifactCreateIntent(
      auth.profileId,
      this.userDataPath,
      request.sourceKey,
      auth.scope
    )
    if (!pending || artifactWriteBodiesMatch(pending.body, artifactWriteBody(request))) {
      return pending
    }
    // The server may have committed the earlier create. Never re-upload it or silently lose its key.
    const confirmation = createHash('sha256')
      .update(pending.idempotencyKey)
      .update(JSON.stringify(artifactWriteBody(request)))
      .digest('hex')
    if (request.discardPendingCreate !== confirmation) {
      throw new PendingArtifactCreateError(confirmation)
    }
    auth.assertCanSend()
    await this.removeCreateIntent(request, auth, pending)
    return null
  }

  private async create(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactAuthContext,
    idempotencyKey: string,
    pending: ArtifactCreateIntent | null
  ): Promise<ArtifactCreateOutcome> {
    const body = artifactWriteBody(request)
    const replaying = pending !== null
    const intent =
      pending ??
      (await getOrCreateArtifactCreateIntent(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope,
        idempotencyKey,
        body,
        auth.assertCanSend
      ))
    if (!artifactWriteBodiesMatch(intent.body, body)) {
      throw new Error('Artifact recovery record changed during publication.')
    }
    if (replaying) {
      // A replay skips the guarded intent write, so it checks the sign-out fence here.
      auth.assertCanSend()
    }
    let response: ArtifactCreateResponse
    try {
      response = await artifactRequest<ArtifactCreateResponse>(apiUrl, token, '', {
        method: 'POST',
        body,
        idempotencyKey: intent.idempotencyKey,
        rateLimitReplay: auth.rateLimitReplay
      })
    } catch (error) {
      // A replay may outlive its server receipt, so never abandon a possibly committed artifact.
      if (!replaying && discardsCreateIntent(error)) {
        await removeArtifactCreateIntent(
          auth.profileId,
          this.userDataPath,
          request.sourceKey,
          auth.scope,
          intent.idempotencyKey
        )
      }
      throw error
    }
    await saveArtifactShareRecord(
      auth.profileId,
      this.userDataPath,
      request.sourceKey,
      {
        slug: response.artifact.slug,
        editToken: response.editToken,
        shareUrl: response.shareUrl,
        expiresAt: response.artifact.expiresAt,
        ...auth.scope
      },
      auth.assertCurrent
    )
    return {
      intent,
      result: {
        change: 'created',
        item: { artifact: response.artifact, shareUrl: response.shareUrl }
      }
    }
  }

  private removeCreateIntent(
    request: ArtifactWriteRequest,
    auth: ArtifactAuthContext,
    intent: ArtifactCreateIntent
  ): Promise<void> {
    return removeArtifactCreateIntent(
      auth.profileId,
      this.userDataPath,
      request.sourceKey,
      auth.scope,
      intent.idempotencyKey
    )
  }

  private async runSerialized<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(key) ?? Promise.resolve()
    let release = (): void => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    const ready = previous.catch(() => {})
    const current = ready.then(() => released)
    this.queues.set(key, current)
    await ready
    try {
      return await operation()
    } finally {
      release()
      if (this.queues.get(key) === current) {
        this.queues.delete(key)
      }
    }
  }
}
