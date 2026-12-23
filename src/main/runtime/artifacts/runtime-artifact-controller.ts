import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListItem,
  ArtifactListOptions,
  ArtifactListPage,
  ArtifactPublishedLink,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '../../../shared/artifacts/artifacts'
import { SharingUnavailableOnHostError } from '../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import {
  ARTIFACT_INDEX_URL_ENV,
  readExternalArtifactIndex
} from '../../artifacts/artifact-index-source'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'

export class RuntimeArtifactController {
  private service: ArtifactCloudService | null = null

  setService(service: ArtifactCloudService): void {
    this.service = service
  }

  hasService(): boolean {
    return this.service !== null
  }

  /** The first page also carries the host's external index; the cloud stays the source of its own items. */
  async list(options: ArtifactListOptions): Promise<ArtifactCloudOperation<ArtifactListPage>> {
    const indexUrl = process.env[ARTIFACT_INDEX_URL_ENV]
    const external = options.cursor ? [] : await readExternalArtifactIndex(indexUrl)
    const service = this.service
    if (!service) {
      if (!indexUrl) {
        throw new SharingUnavailableOnHostError()
      }
      return { status: 'ok', value: { artifacts: external } }
    }
    try {
      const result = await service.list(options)
      if (result.status !== 'ok') {
        return external.length > 0 ? { status: 'ok', value: { artifacts: external } } : result
      }
      if (external.length === 0) {
        return result
      }
      const externalSlugs = new Set(external.map(({ artifact }) => artifact.slug))
      return {
        status: 'ok',
        value: {
          ...result.value,
          artifacts: [
            ...external,
            ...result.value.artifacts.filter(({ artifact }) => !externalSlugs.has(artifact.slug))
          ]
        }
      }
    } catch (error) {
      if (error instanceof SharingUnavailableOnHostError && external.length > 0) {
        return { status: 'ok', value: { artifacts: external } }
      }
      throw error
    }
  }

  getPublishedLink(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<ArtifactPublishedLink | null>> {
    return this.requireService().getPublishedLink(request)
  }

  share(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.requireService().share(request)
  }

  publish(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactPublishResult>> {
    return this.requireService().publish(request)
  }

  update(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.requireService().update(request)
  }

  unshare(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<void>> {
    return this.requireService().unshare(request)
  }

  delete(id: string, options: ArtifactCloudOptions): Promise<ArtifactCloudOperation<void>> {
    return this.requireService().delete(id, options)
  }

  private requireService(): ArtifactCloudService {
    if (!this.service) {
      throw new SharingUnavailableOnHostError('artifacts')
    }
    return this.service
  }
}
