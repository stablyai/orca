import { isArtifactSharingEnabled } from '../../../shared/artifacts/artifact-sharing-gate'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { isTeamFeatureBlocked } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type { ArtifactCloudService } from '../../artifacts/artifact-cloud-service'
import type {
  ArtifactCloudOperation,
  ArtifactCloudOptions,
  ArtifactListItem,
  ArtifactListOptions,
  ArtifactListPage,
  ArtifactPublishResult,
  ArtifactPublishedLink,
  ArtifactDocumentPublicationState,
  ArtifactWriteRequest
} from '../../../shared/artifacts/artifacts'
import { LegacyWorkerTerminalSurface } from '../orchestration/terminal-authority/legacy-worker-terminal-surface'

export abstract class RuntimeArtifactOperations extends LegacyWorkerTerminalSurface {
  setArtifactService(service: ArtifactCloudService): void {
    this.artifacts.setService(service)
  }

  mobileArtifactsAvailable(): boolean {
    return (
      this.artifacts.hasService() &&
      isArtifactSharingEnabled(this.store?.getSettings?.()) &&
      !isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.artifactSharing)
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

  getPublishedDocumentArtifactState(request: {
    sourceKey: string
  }): Promise<ArtifactCloudOperation<ArtifactDocumentPublicationState>> {
    return this.artifacts.getPublishedDocumentState(request)
  }

  shareArtifact(request: ArtifactWriteRequest): Promise<ArtifactCloudOperation<ArtifactListItem>> {
    return this.artifacts.share(request)
  }

  publishArtifact(
    request: ArtifactWriteRequest,
    signal?: AbortSignal
  ): Promise<ArtifactCloudOperation<ArtifactPublishResult>> {
    return this.artifacts.publish(request, signal)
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
