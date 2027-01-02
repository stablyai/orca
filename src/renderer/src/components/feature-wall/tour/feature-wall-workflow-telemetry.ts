import {
  getFeatureWallMediaTile,
  type FeatureWallWorkflow
} from '#shared/feature-education/explore/feature-wall-workflows'
import type { FeatureWallOpenSourceTelemetry } from '#shared/telemetry/schemas/telemetry-property-schemas'
import { track } from '@/diagnostics/telemetry/telemetry'

export function trackFeatureWallWorkflowSelected(
  { id, primaryTileId }: Pick<FeatureWallWorkflow, 'id' | 'primaryTileId'>,
  source: FeatureWallOpenSourceTelemetry
): void {
  track('feature_wall_group_selected', { group_id: id, source })
  const tile = getFeatureWallMediaTile(primaryTileId)
  if (tile) {
    track('feature_wall_feature_selected', { group_id: id, tile_id: tile.id, source })
    // Preserve legacy analytics until dashboards read feature_wall_feature_selected.
    track('feature_wall_tile_focused', { tile_id: tile.id })
  }
}
