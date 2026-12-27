import { defineMethod } from '../../core'
import {
  ArtifactsDeleteParams,
  ListOptions,
  LocalSourcesParams,
  MobileArtifactListParams,
  SourceRequest,
  WriteRequest
} from '../../../../../shared/rpc-contract/artifacts/artifacts-params'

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
    name: 'artifacts.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ListOptions,
    handler: (params, { runtime }) => runtime.parts.commands.artifacts.list(params)
  }),
  defineMethod({
    name: 'artifacts.listLocalSources',
    permission: 'desktop-control',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: LocalSourcesParams,
    handler: (params, { runtime, windowKey }) => {
      // These are this computer's file paths, so only Orca's own window may read them.
      if (windowKey === undefined) {
        throw new Error(
          'Artifact source files can be listed only by the Orca window on this computer.'
        )
      }
      return runtime.parts.commands.artifacts.listLocalSources(params)
    }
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
