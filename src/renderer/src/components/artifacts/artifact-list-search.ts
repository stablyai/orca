import type { ArtifactListItem } from '#shared/artifacts/artifacts'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toSearchWords
} from '#shared/quick-open/quick-open-path-search'
import { artifactName, artifactTypeLabel } from './artifact-display-labels'
import type { Translate } from '../../i18n/use-translate'

/** Pasted queries above this are clamped so filtering never runs on unbounded input. */
const ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES = 2 * 1024

function artifactSearchHaystack(item: ArtifactListItem, t?: Translate): string {
  return foldSearchText(
    [
      artifactName(item),
      item.artifact.originalFileName,
      item.artifact.slug,
      artifactTypeLabel(item, t)
    ]
      .filter((value): value is string => Boolean(value))
      .join('\n')
  )
}

/** Retain at most maxBytes+1 code units for the UTF-8 limit check; discard the rest before storing a multi-MB paste. */
export function clampArtifactListSearchQuery(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES
): string {
  return rawQuery.length <= maxBytes + 1 ? rawQuery : rawQuery.slice(0, maxBytes + 1)
}

export function filterArtifactsBySearchQuery(
  artifacts: readonly ArtifactListItem[],
  query: string,
  t?: Translate
): readonly ArtifactListItem[] {
  // Why: length pre-check short-circuits multi-MB pastes before the UTF-8 scan.
  if (isClipboardTextByteLengthOverLimit(query, ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES)) {
    return artifacts
  }
  // Why per word: the indexed fields have a fixed order, and a person may type them in any other.
  const words = toSearchWords(query)
  if (words.length === 0) {
    return artifacts
  }
  return artifacts.filter((item) => {
    const haystack = artifactSearchHaystack(item, t)
    return words.every((word) => includesComposedSearchText(haystack, word))
  })
}
