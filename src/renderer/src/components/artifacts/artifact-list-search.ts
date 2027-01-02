import type { ArtifactListItem } from '#shared/artifacts/artifacts'
import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  type ComposedSearchQuery,
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { artifactName, artifactTypeLabel } from './artifact-display-labels'
import type { Translate } from '../../i18n/use-translate'

/** Pasted queries above this are clamped so filtering never runs on unbounded input. */
const ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES = 2 * 1024
const SEARCH_WORD_SEPARATOR = /\s+/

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

/** Active search words, or null when the list must stay unfiltered. */
function activeArtifactListSearchWords(
  rawQuery: string,
  maxBytes = ARTIFACT_LIST_SEARCH_QUERY_MAX_BYTES
): readonly ComposedSearchQuery[] | null {
  // Why: length pre-check short-circuits multi-MB pastes before the UTF-8 scan.
  if (isClipboardTextByteLengthOverLimit(rawQuery, maxBytes)) {
    return null
  }
  const trimmed = rawQuery.trim()
  if (trimmed.length === 0) {
    return null
  }
  // Why per word: the indexed fields have a fixed order, and a person may type them in any other.
  return [...new Set(foldSearchText(trimmed).split(SEARCH_WORD_SEPARATOR))].map(
    toComposedSearchQuery
  )
}

export function filterArtifactsBySearchQuery(
  artifacts: readonly ArtifactListItem[],
  query: string,
  t?: Translate
): readonly ArtifactListItem[] {
  // Why: normalize once per filter, not once per artifact.
  const words = activeArtifactListSearchWords(query)
  if (words === null) {
    return artifacts
  }
  return artifacts.filter((item) => {
    const haystack = artifactSearchHaystack(item, t)
    return words.every((word) => includesComposedSearchText(haystack, word))
  })
}
