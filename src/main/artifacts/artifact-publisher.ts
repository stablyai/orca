import { ArtifactOperationQueue } from './artifact-operation-queue'
import {
  assertArtifactPublicationExpected,
  hasArtifactPublicationExpectation,
  assertArtifactPublicationScope,
  artifactPublicationScopeKey,
  artifactPublicationChanged
} from './artifact-publication-expectation'
import type {
  ArtifactListItem,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '../../shared/artifacts/artifacts'
import { OrcaCloudRequestError } from '../orca-profiles/cloud-auth/profile-cloud-client'
import {
  artifactRequest,
  artifactWriteBody,
  artifactWriteBodiesMatch
} from './artifact-cloud-request'
import type { ArtifactRateLimitReplay } from './artifact-cloud-auth-context'
import {
  type ArtifactCreateIntent,
  getArtifactCreateIntent,
  getOrCreateArtifactCreateIntent,
  removeArtifactCreateIntent
} from './artifact-create-intent-store'
import {
  type ArtifactShareScope,
  getArtifactShareRecord,
  refreshArtifactShareRecordExpiration,
  removeArtifactShareRecords,
  saveArtifactShareRecord
} from './artifact-share-record-store'

type ArtifactCreateResponse = ArtifactListItem & { editToken: string }

type ArtifactCreateOutcome = {
  editToken: string
  intent: ArtifactCreateIntent
  result: ArtifactPublishResult
}

function discardsCreateIntent(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode >= 400 &&
    error.statusCode < 500 &&
    ![408, 409, 425, 429].includes(error.statusCode)
  )
}

type ArtifactPublishAuthContext = {
  profileId: string
  scope: ArtifactShareScope
  assertCurrent: () => void
  assertCanSend: () => void
  rateLimitReplay: ArtifactRateLimitReplay
}

export class ArtifactPublisher {
  private readonly operations = new ArtifactOperationQueue()

  constructor(private readonly userDataPath: string) {}

  async share(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactPublishAuthContext,
    idempotencyKey: string
  ): Promise<ArtifactListItem> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      const pending = await getArtifactCreateIntent(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope
      )
      const created = await this.create(request, token, apiUrl, auth, idempotencyKey, pending)
      if (pending && !artifactWriteBodiesMatch(pending.body, artifactWriteBody(request))) {
        const item = await this.updateExisting(request, token, apiUrl, auth, {
          slug: created.result.item.artifact.slug,
          editToken: created.editToken
        })
        await this.removeCreateIntent(request, auth, created.intent)
        return item
      }
      await this.removeCreateIntent(request, auth, created.intent)
      return created.result.item
    })
  }

  publish(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactPublishAuthContext,
    idempotencyKey: string
  ): Promise<ArtifactPublishResult> {
    return this.runForSource(request.sourceKey, auth, async () => {
      auth.assertCurrent()
      assertArtifactPublicationScope(request.expectedScopeKey, auth)
      const record = await getArtifactShareRecord(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope,
        {
          requireOwnedScope: hasArtifactPublicationExpectation(request),
          assertCurrent: auth.assertCurrent
        }
      )
      const pending = await getArtifactCreateIntent(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope
      )
      auth.assertCurrent()
      assertArtifactPublicationExpected(request, record, pending?.body)
      const conditionalUpdate = record !== null && request.expectedShareUrl !== undefined
      const completedIntent =
        conditionalUpdate && pending && record?.createIdempotencyKey === pending.idempotencyKey
          ? pending
          : null
      if (pending && !conditionalUpdate) {
        const created = await this.create(request, token, apiUrl, auth, idempotencyKey, pending)
        if (artifactWriteBodiesMatch(pending.body, artifactWriteBody(request))) {
          await this.removeCreateIntent(request, auth, created.intent)
          return created.result
        }
        const item = await this.updateExisting(request, token, apiUrl, auth, {
          slug: created.result.item.artifact.slug,
          editToken: created.editToken
        })
        await this.removeCreateIntent(request, auth, created.intent)
        return { change: 'created', item }
      }
      if (record) {
        try {
          const item = await this.updateExisting(request, token, apiUrl, auth, record)
          if (completedIntent) {
            await this.removeCreateIntent(request, auth, completedIntent)
          }
          return { change: 'updated', item }
        } catch (error) {
          if (!(error instanceof OrcaCloudRequestError) || error.statusCode !== 404) {
            throw error
          }
          if (completedIntent) {
            await this.removeCreateIntent(request, auth, completedIntent)
          }
          await removeArtifactShareRecords(
            auth.profileId,
            this.userDataPath,
            auth.scope,
            { sourceKey: request.sourceKey, slug: record.slug },
            auth.assertCurrent
          )
          if (request.expectedShareUrl !== undefined) {
            throw artifactPublicationChanged()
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
    auth: Pick<ArtifactPublishAuthContext, 'profileId' | 'scope'>,
    operation: () => Promise<T>
  ): Promise<T> {
    const key = JSON.stringify(['source', auth.profileId, sourceKey])
    return this.operations.run(key, operation)
  }

  runForSlug<T>(
    slug: string,
    auth: Pick<ArtifactPublishAuthContext, 'profileId' | 'scope'>,
    operation: () => Promise<T>
  ): Promise<T> {
    const key = JSON.stringify(['slug', artifactPublicationScopeKey(auth), slug])
    return this.operations.run(key, operation)
  }

  private updateExisting(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactPublishAuthContext,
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

  private async create(
    request: ArtifactWriteRequest,
    token: string,
    apiUrl: string,
    auth: ArtifactPublishAuthContext,
    idempotencyKey: string,
    pending: ArtifactCreateIntent | null
  ): Promise<ArtifactCreateOutcome> {
    const replaying = pending !== null
    if (
      pending?.requireMatchingBody &&
      !artifactWriteBodiesMatch(pending.body, artifactWriteBody(request))
    ) {
      throw new Error(
        'artifact_publication_changed: A previous document publication is awaiting recovery. Retry with its original content before publishing another version.'
      )
    }
    const intent =
      pending ??
      (await getOrCreateArtifactCreateIntent(
        auth.profileId,
        this.userDataPath,
        request.sourceKey,
        auth.scope,
        idempotencyKey,
        artifactWriteBody(request),
        auth.assertCanSend,
        hasArtifactPublicationExpectation(request) ? { requireMatchingBody: true } : {}
      ))
    try {
      auth.assertCanSend()
    } catch (error) {
      if (!pending && intent.idempotencyKey === idempotencyKey) {
        await this.removeCreateIntent(request, auth, intent)
      }
      throw error
    }
    let response: ArtifactCreateResponse
    try {
      response = await artifactRequest<ArtifactCreateResponse>(apiUrl, token, '', {
        method: 'POST',
        body: intent.body,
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
        createIdempotencyKey: intent.idempotencyKey,
        ...auth.scope
      },
      auth.assertCurrent,
      { requireOwnedScope: hasArtifactPublicationExpectation(request) }
    )
    return {
      editToken: response.editToken,
      intent,
      result: {
        change: 'created',
        item: { artifact: response.artifact, shareUrl: response.shareUrl }
      }
    }
  }

  private removeCreateIntent(
    request: ArtifactWriteRequest,
    auth: ArtifactPublishAuthContext,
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
}
