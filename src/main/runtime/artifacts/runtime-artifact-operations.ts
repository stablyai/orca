import { isArtifactSharingEnabled } from '../../../shared/artifacts/artifact-sharing-gate'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/topo-profiles/topo-cloud-team-policy'
import { isTeamFeatureBlocked } from '../../topo-profiles/cloud-auth/active-team-capabilities'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListItem,
  ArtifactListOptions,
  ArtifactListPage,
  ArtifactPublishResult,
  ArtifactPublishedLink,
  ArtifactWriteRequest
} from '../../../shared/artifacts/artifacts'
import { RuntimeClaudeArtifactOperations } from './runtime-claude-artifact-operations'

export abstract class RuntimeArtifactOperations extends RuntimeClaudeArtifactOperations {
  setArtifactService(service: ArtifactCloudService): void {
    this.artifacts.setService(service)
  }

  mobileArtifactsAvailable(): boolean {
    return (
      this.artifacts.hasService() &&
      isArtifactSharingEnabled(this.store?.getSettings?.()) &&
      !isTeamFeatureBlocked(TOPO_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
    )
  }

  listArtifacts(options: ArtifactListOptions): Promise<ArtifactCloudOperation<ArtifactListPage>> {
    return this.artifacts.list(options)
  }

  getPublishedArtifactLink(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<ArtifactPublishedLink | null>> {
    return this.artifacts.getPublishedLink(request)
  }

  shareArtifact(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.artifacts.share(request)
  }

  publishArtifact(
    request: ArtifactWriteRequest
  ): Promise<ArtifactCloudOperation<ArtifactPublishResult>> {
    return this.artifacts.publish(request)
  }

  updateArtifact(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.artifacts.update(request)
  }

  unshareArtifact(
    request: ArtifactCloudOptions & { sourceKey: string }
  ): Promise<ArtifactCloudOperation<void>> {
    return this.artifacts.unshare(request)
  }

  deleteArtifact(id: string, options: ArtifactCloudOptions): Promise<ArtifactCloudOperation<void>> {
    return this.artifacts.delete(id, options)
  }
}
