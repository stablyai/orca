import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListItem,
  ArtifactListOptions,
  ArtifactListPage,
  ArtifactPublishedLink,
  ArtifactPublishResult,
  ArtifactUpdateSource,
  ArtifactUpdateTarget,
  ArtifactWriteRequest
} from '../../../shared/artifacts/artifacts'
import { isArtifactSharingEnabled } from '../../../shared/artifacts/artifact-sharing-gate'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { SharingUnavailableOnHostError } from '../../../shared/remote-runtime/host-status/sharing-unavailable-on-host'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import { isTeamFeatureBlocked } from '../../orca-profiles/cloud-auth/active-team-capabilities'

export class RuntimeArtifactController {
  private service: ArtifactCloudService | null = null

  constructor(private readonly getSettings: () => Parameters<typeof isArtifactSharingEnabled>[0]) {}

  setService(service: ArtifactCloudService): void {
    this.service = service
  }

  hasService(): boolean {
    return this.service !== null
  }

  availableOnMobile(): boolean {
    return (
      this.hasService() &&
      isArtifactSharingEnabled(this.getSettings()) &&
      !isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
    )
  }

  list(options: ArtifactListOptions): Promise<ArtifactCloudOperation<ArtifactListPage>> {
    return this.requireService().list(options)
  }

  getPublishedLink(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<ArtifactPublishedLink | null>> {
    return this.requireService().getPublishedLink(request)
  }

  resolveUpdateSource(
    target: ArtifactUpdateTarget
  ): Promise<ArtifactCloudOperation<ArtifactUpdateSource | null>> {
    return this.requireService().resolveUpdateSource(target)
  }

  updateSelected(source: ArtifactUpdateSource): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.requireService().updateSelected(source)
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
