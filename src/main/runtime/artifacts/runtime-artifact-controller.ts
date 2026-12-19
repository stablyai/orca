import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListItem,
  ArtifactListOptions,
  ArtifactListPage,
  ArtifactPublishedLink,
  ArtifactDocumentPublicationState,
  ArtifactPublishResult,
  ArtifactWriteRequest
} from '../../../shared/artifacts/artifacts'
import { SharingUnavailableOnHostError } from '../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'

export class RuntimeArtifactController {
  private service: ArtifactCloudService | null = null

  setService(service: ArtifactCloudService): void {
    this.service = service
  }

  hasService(): boolean {
    return this.service !== null
  }

  list(options: ArtifactListOptions): Promise<ArtifactCloudOperation<ArtifactListPage>> {
    return this.requireService().list(options)
  }

  getPublishedLink(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<ArtifactPublishedLink | null>> {
    return this.requireService().getPublishedLink(request)
  }

  getPublishedDocumentState(request: {
    sourceKey: string
  }): Promise<ArtifactCloudOperation<ArtifactDocumentPublicationState>> {
    return this.requireService().getPublishedDocumentState(request)
  }

  share(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.requireService().share(request)
  }

  publish(
    request: ArtifactWriteRequest,
    signal?: AbortSignal
  ): Promise<ArtifactCloudOperation<ArtifactPublishResult>> {
    return this.requireService().publish(request, signal)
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
