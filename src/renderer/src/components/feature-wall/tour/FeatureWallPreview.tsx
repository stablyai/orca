import { useState } from 'react'
import type { JSX } from 'react'
import { ChevronRight } from 'lucide-react'
import {
  getFeatureWallMediaTile,
  type FeatureWallWorkflow
} from '../../../../../shared/feature-education/explore/feature-wall-workflows'
import type { FeatureWallOpenSourceTelemetry } from '../../../../../shared/telemetry/schemas/telemetry-property-schemas'
import { track } from '@/diagnostics/telemetry/telemetry'
import { useTranslate } from '@/i18n/use-translate'
import { getLocalizedFeatureWallTileTitle } from './feature-wall-tour-localized-copy'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

export function PreviewMedia(props: {
  posterUrl: string | null
  gifUrl: string | null
  showGif: boolean
  workflowTitle: string
}): JSX.Element {
  const { posterUrl, gifUrl, showGif, workflowTitle } = props
  const [posterFailed, setPosterFailed] = useState(false)
  const [gifFailed, setGifFailed] = useState(false)
  const renderPoster = posterUrl !== null && !posterFailed
  const renderGif = showGif && gifUrl !== null && !gifFailed

  return (
    <figure
      className="relative aspect-[16/10] w-full overflow-hidden rounded-md border border-border bg-muted"
      aria-hidden
    >
      {renderPoster ? (
        <img
          src={posterUrl ?? undefined}
          alt=""
          className="absolute inset-0 size-full object-cover"
          draggable={false}
          onError={() => setPosterFailed(true)}
        />
      ) : null}
      {renderGif ? (
        <img
          src={gifUrl ?? undefined}
          alt=""
          className="absolute inset-0 size-full object-cover"
          draggable={false}
          onError={() => setGifFailed(true)}
        />
      ) : null}
      {!renderPoster && !renderGif ? (
        <div className="absolute inset-0 flex items-end p-4">
          <span className="text-sm font-semibold text-foreground">{workflowTitle}</span>
        </div>
      ) : null}
    </figure>
  )
}

export function RelatedFeatures(props: {
  workflow: FeatureWallWorkflow
  source: FeatureWallOpenSourceTelemetry
}): JSX.Element | null {
  const t = useTranslate()
  const { workflow, source } = props
  const items = workflow.relatedTileIds
    .map((id) => getFeatureWallMediaTile(id))
    .filter((tile): tile is NonNullable<typeof tile> => tile !== null)
  if (items.length === 0) {
    return null
  }
  return (
    <div className="border-t border-border pt-3.5">
      <h4 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
        {t('auto.components.feature.wall.FeatureWallPreview.a666384798', 'Also in this workflow')}
      </h4>
      <ul className="flex flex-col gap-1" role="list">
        {items.map((tile) => (
          <li key={tile.id}>
            <button
              type="button"
              onClick={(event) => {
                track('feature_wall_docs_clicked', {
                  group_id: workflow.id,
                  tile_id: tile.id,
                  source
                })
                track('feature_wall_tile_clicked', { tile_id: tile.id })
                openAppHttpLink(tile.docsUrl, { event })
              }}
              className="inline-flex items-center gap-1.5 text-left text-[13px] hover:underline hover:underline-offset-2"
            >
              {getLocalizedFeatureWallTileTitle(tile.id)}
              <span className="text-2xs text-muted-foreground">
                {t('featureWall.upstreamDocs', 'Upstream')}
              </span>
              <ChevronRight className="size-3 text-muted-foreground" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
