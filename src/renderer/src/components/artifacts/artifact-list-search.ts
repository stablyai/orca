import type { ArtifactListItem } from '../../../../shared/artifacts/artifacts'
import { isClipboardTextByteLengthOverLimit } from '../../../../shared/clipboard/clipboard-text'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../shared/quick-open/quick-open-path-search'
import { artifactName, artifactTypeLabel } from './artifact-display-labels'
import type { Translate } from '../../i18n/use-translate'

/** Pasted queries above this are clamped so filtering never runs on unbounded input. */
export const ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES = 2 * 1024

export function artifactSearchHaystack(item: ArtifactListItem, t?: Translate): string {
  return [
    artifactName(item),
    item.artifact.originalFileName,
    item.artifact.slug,
    artifactTypeLabel(item, t)
  ]
    .filter((value): value is string => Boolean(value))
    .join('\n')
    .toLowerCase()
}

/** Retain at most maxBytes+1 code units for the UTF-8 limit check; discard the rest before storing a multi-MB paste. */
export function clampArtifactListSearchQuery(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES
): string {
  return rawQuery.length <= maxBytes + 1 ? rawQuery : rawQuery.slice(0, maxBytes + 1)
}

/** Active query, or null when the list must stay unfiltered. */
export function activeArtifactListSearchQuery(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES
): ComposedSearchQuery | null {
  // Why: length pre-check short-circuits multi-MB pastes before the UTF-8 scan.
  if (isClipboardTextByteLengthOverLimit(rawQuery, maxBytes)) {
    return null
  }
  const trimmed = rawQuery.trim()
  return trimmed.length === 0 ? null : toComposedSearchQuery(trimmed)
}

export function artifactMatchesSearchQuery(item: ArtifactListItem, query: string): boolean {
  const activeQuery = activeArtifactListSearchQuery(query)
  return (
    activeQuery === null || includesComposedSearchText(artifactSearchHaystack(item), activeQuery)
  )
}

export function filterArtifactsBySearchQuery(
  artifacts: readonly ArtifactListItem[],
  query: string,
  t?: Translate
): readonly ArtifactListItem[] {
  // Why: normalize once per filter, not once per artifact.
  const activeQuery = activeArtifactListSearchQuery(query)
  if (activeQuery === null) {
    return artifacts
  }
  return artifacts.filter((item) =>
    includesComposedSearchText(artifactSearchHaystack(item, t), activeQuery)
  )
}
