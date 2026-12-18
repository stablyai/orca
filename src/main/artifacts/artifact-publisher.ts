import type {
  ArtifactListItem,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import { artifactRequest, artifactWriteBody } from './artifact-cloud-request'
import {
  artifactWriteBodiesMatch,
  discardsCreateIntent,
  selectPendingCreate
} from './artifact-create-recovery'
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
  editToken: string
  result: ArtifactPublishResult
}

// Owned by one cloud-service call. A session refresh re-enters the publisher with this same state.
type WriteOperation = {
  idempotencyKey: string
  discard?: { source: string; target?: string | null }
  recovered?: ArtifactCreateOutcome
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
    operation: WriteOperation
  ): Promise<ArtifactListItem> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      const pending = await this.matchingIntent(request, auth, operation, 'share')
      const created =
        operation.recovered ??
        (await this.create(request, token, apiUrl, auth, operation.idempotencyKey, pending))
      let item = created.result.item
      if (request.recoverPendingCreate) {
        // Keep the recovered target across a PUT auth retry. Never look it up by file again.
        operation.recovered = created
        item = await this.updateExisting(request, token, apiUrl, auth, {
          slug: item.artifact.slug,
          editToken: created.editToken
        })
      }
      await this.removeCreateIntent(request, auth, created.intent)
      return item
    })
  }

  publish(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactAuthContext,
    operation: WriteOperation
  ): Promise<ArtifactPublishResult> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      const { idempotencyKey } = operation
      const pending = await this.matchingIntent(request, auth, operation, 'publish')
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
      // A different share can finish while the session refreshes outside the source queue.
      if (operation.discard) {
        const target = record?.slug ?? null
        if (operation.discard.target !== undefined && operation.discard.target !== target) {
          throw new Error('The shared link changed. Check the current link and try again.')
        }
        operation.discard.target = target
      }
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
          if (operation.discard) {
            operation.discard.target = null
          }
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

  private async matchingIntent(
    request: ArtifactWriteRequest,
    auth: ArtifactAuthContext,
    operation: WriteOperation,
    action: 'share' | 'publish'
  ) {
    const pending = await getArtifactCreateIntent(
      auth.profileId,
      this.userDataPath,
      request.sourceKey,
      auth.scope
    )
    const source = artifactOperationQueueKey('source', auth, request.sourceKey)
    if (!pending && operation.discard?.source === source) {
      return null
    }
    if (selectPendingCreate(pending, request, action) !== 'discard' || !pending) {
      return pending
    }
    auth.assertCanSend()
    await this.removeCreateIntent(request, auth, pending)
    operation.discard = { source }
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
    const body =
      pending && request.recoverPendingCreate
        ? artifactWriteBody({ ...pending.body, sourceKey: request.sourceKey })
        : artifactWriteBody(request)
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
        await this.removeCreateIntent(request, auth, intent)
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
      editToken: response.editToken,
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
