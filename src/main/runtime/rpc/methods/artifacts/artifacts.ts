import { defineMethod } from '../../core'
import {
  ArtifactsDeleteParams,
  DocumentWriteRequest,
  DocumentSourceRequest,
  ListOptions,
  MobileArtifactListParams,
  SourceRequest,
  WriteRequest
} from '#shared/rpc-contract/artifacts/artifacts-params'

export const ARTIFACT_METHODS = [
  defineMethod({
    name: 'artifacts.mobileAvailability',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: null,
    handler: (_params, { runtime }) => runtime.parts.commands.artifacts.availableOnMobile()
  }),
  defineMethod({
    name: 'artifacts.mobileList',
    permission: 'workspace',
    share: 'not-shared',
    // The paired desktop owns the cloud session. Phones may only read the library.
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: MobileArtifactListParams,
    handler: async ({ cursor }, { runtime }) => {
      if (!runtime.parts.commands.artifacts.availableOnMobile()) {
        return { status: 'disabled' }
      }
      const result = await runtime.parts.commands.artifacts.list({ cursor })
      if (!runtime.parts.commands.artifacts.availableOnMobile()) {
        return { status: 'disabled' }
      }
      if (result.status !== 'ok') {
        return { status: result.status }
      }
      return {
        status: 'ok',
        value: {
          nextCursor: result.value.nextCursor,
          artifacts: result.value.artifacts
            .filter(({ artifact }) => !artifact.deletedAt)
            .map(({ artifact, shareUrl }) => {
              const { slug, title, originalFileName, sourceContentType, updatedAt, expiresAt } =
                artifact
              return {
                shareUrl,
                artifact: { slug, title, originalFileName, sourceContentType, updatedAt, expiresAt }
              }
            })
        }
      }
    }
  }),
  defineMethod({
    name: 'artifacts.getPublishedDocumentLink',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DocumentSourceRequest,
    handler: (params, { runtime }) =>
      runtime.parts.commands.artifacts.getPublishedDocumentState(params)
  }),
  defineMethod({
    name: 'artifacts.publishDocument',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'paired-desktop', teammate: 'refused' },
    params: DocumentWriteRequest,
    handler: (params, { runtime, signal }) =>
      runtime.parts.commands.artifacts.publish(params, signal)
  }),
  defineMethod({
    name: 'artifacts.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListOptions,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.list(params)
  }),
  defineMethod({
    name: 'artifacts.getPublishedLink',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SourceRequest,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.getPublishedLink(params)
  }),
  defineMethod({
    name: 'artifacts.share',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.share(params)
  }),
  defineMethod({
    name: 'artifacts.publish',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.publish(params)
  }),
  defineMethod({
    name: 'artifacts.update',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.update(params)
  }),
  defineMethod({
    name: 'artifacts.unshare',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: SourceRequest,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.unshare(params)
  }),
  defineMethod({
    name: 'artifacts.delete',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ArtifactsDeleteParams,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.delete(params.id, params)
  })
]
