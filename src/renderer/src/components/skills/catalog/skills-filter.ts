import type {
  DiscoveredSkill,
  SkillSourceKind
} from '../../../../../shared/skills/discovery/skills'
import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  composeQuickOpenText,
  foldFinalSigma,
  NON_ASCII,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/composed-search-text'
import { skillMatchesAgent } from './skill-agent-filter'

export type SkillsFilterState = {
  query: string
  sourceKind: SkillSourceKind | 'all'
  /** Owning agent id, or 'all'. Resolved from the root a skill was found in. */
  agent: string
}

export const SKILLS_FILTER_QUERY_MAX_BYTES = 2 * 1024

export function isSkillsFilterQueryTooLarge(
  query: string,
  maxBytes = SKILLS_FILTER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

function normalize(value: string): string {
  return value.trim().toLowerCase()
}

// Keyed by the catalog's skill objects, so each name is composed once per load, not per keystroke.
// The first sigma query replaces the NFC name with its folded form, which sigma-free needles match too.
const composedSkillNames = new WeakMap<DiscoveredSkill, string | { folded: string }>()

function composedSkillName(skill: DiscoveredSkill, foldSigma: boolean): string {
  const entry = composedSkillNames.get(skill)
  if (typeof entry === 'object') {
    return entry.folded
  }
  const composed = entry ?? composeQuickOpenText(skill.name.toLowerCase())
  if (!foldSigma) {
    if (entry === undefined) {
      composedSkillNames.set(skill, composed)
    }
    return composed
  }
  // ASCII names hold no ς to fold.
  const folded = NON_ASCII.test(composed) ? foldFinalSigma(composed) : composed
  composedSkillNames.set(skill, { folded })
  return folded
}

export function filterSkills(
  skills: readonly DiscoveredSkill[],
  filters: SkillsFilterState,
  agentByRootPath: ReadonlyMap<string, string> = new Map(),
  sourceLabels: ReadonlyMap<string, string> = new Map()
): DiscoveredSkill[] {
  if (isSkillsFilterQueryTooLarge(filters.query)) {
    return []
  }
  const query = normalize(filters.query)
  // Why: macOS can store a skill folder's name decomposed (NFD) while typed text is composed (NFC).
  const { composed: composedQuery, foldSigma } = toComposedSearchQuery(query)
  return skills.filter((skill) => {
    if (filters.sourceKind !== 'all' && skill.sourceKind !== filters.sourceKind) {
      return false
    }
    if (!skillMatchesAgent(skill, filters.agent, agentByRootPath)) {
      return false
    }
    if (!query) {
      return true
    }
    const haystack = [
      skill.name,
      skill.description ?? '',
      // Search what the row shows: the translated source label.
      sourceLabels.get(skill.sourceLabel) ?? skill.sourceLabel,
      skill.directoryPath,
      skill.providers.join(' ')
    ]
      .join(' ')
      .toLowerCase()
    return (
      haystack.includes(query) ||
      (composedQuery !== null && composedSkillName(skill, foldSigma).includes(composedQuery))
    )
  })
}

export function countSkillsBySource(
  skills: readonly DiscoveredSkill[]
): Record<SkillSourceKind, number> {
  return skills.reduce<Record<SkillSourceKind, number>>(
    (counts, skill) => {
      counts[skill.sourceKind] += 1
      return counts
    },
    { home: 0, repo: 0, bundled: 0, plugin: 0 }
  )
}
