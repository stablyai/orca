import { defineMethod } from '../../core'
import {
  ArtifactsDeleteParams,
  DocumentWriteRequest,
  DocumentSourceRequest,
  ListOptions,
  MobileArtifactListParams,
  SourceRequest,
  WriteRequest
} from '../../../../../shared/rpc-contract/artifacts/artifacts-params'

export const ARTIFACT_METHODS = [
  defineMethod({
    name: 'artifacts.mobileAvailability',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, { runtime }) => runtime.mobileArtifactsAvailable()
  }),
  defineMethod({
    name: 'artifacts.mobileList',
    permission: 'workspace',
    share: 'not-shared',
    params: MobileArtifactListParams,
    handler: async ({ cursor }, { runtime }) => {
      if (!runtime.mobileArtifactsAvailable()) {
        return { status: 'disabled' }
      }
      const result = await runtime.listArtifacts({ cursor })
      if (!runtime.mobileArtifactsAvailable()) {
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
    params: DocumentSourceRequest,
    handler: (params, { runtime }) => runtime.getPublishedDocumentArtifactState(params)
  }),
  defineMethod({
    name: 'artifacts.publishDocument',
    permission: 'workspace',
    share: 'not-shared',
    params: DocumentWriteRequest,
    handler: (params, { runtime, signal }) => runtime.publishArtifact(params, signal)
  }),
  defineMethod({
    name: 'artifacts.list',
    permission: 'workspace',
    share: 'not-shared',
    params: ListOptions,
    handler: (params, { runtime }) => runtime.listArtifacts(params)
  }),
  defineMethod({
    name: 'artifacts.getPublishedLink',
    permission: 'workspace',
    share: 'not-shared',
    params: SourceRequest,
    handler: (params, { runtime }) => runtime.getPublishedArtifactLink(params)
  }),
  defineMethod({
    name: 'artifacts.share',
    permission: 'workspace',
    share: 'not-shared',
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.shareArtifact(params)
  }),
  defineMethod({
    name: 'artifacts.publish',
    permission: 'workspace',
    share: 'not-shared',
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.publishArtifact(params)
  }),
  defineMethod({
    name: 'artifacts.update',
    permission: 'workspace',
    share: 'not-shared',
    params: WriteRequest,
    handler: (params, { runtime }) => runtime.updateArtifact(params)
  }),
  defineMethod({
    name: 'artifacts.unshare',
    permission: 'workspace',
    share: 'not-shared',
    params: SourceRequest,
    handler: (params, { runtime }) => runtime.unshareArtifact(params)
  }),
  defineMethod({
    name: 'artifacts.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: ArtifactsDeleteParams,
    handler: (params, { runtime }) => runtime.deleteArtifact(params.id, params)
  })
]
