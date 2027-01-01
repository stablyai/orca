import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

type SearchableSkill = { name: string; description: string | null; label?: string }

const SEARCH_WORD_SEPARATOR = /\s+/

/** Same folding and composed matching as the Skills catalog filter, over the fields a bot skill row shows. */
export function filterSkillList<T extends SearchableSkill>(
  skills: readonly T[],
  query: string
): readonly T[] {
  const folded = foldSearchText(query.trim())
  const words = folded ? folded.split(SEARCH_WORD_SEPARATOR).map(toComposedSearchQuery) : []
  if (words.length === 0) {
    return skills
  }
  return skills.filter((skill) => {
    const haystack = foldSearchText(
      [skill.name, skill.description ?? '', skill.label ?? ''].join(' ')
    )
    return words.every((word) => includesComposedSearchText(haystack, word))
  })
}
