export type SettingsSearchSynonymQueryCandidate<TQuery> = {
  state: TQuery
  scoreScale: number
}

const SETTINGS_SEARCH_SYNONYM_SCORE_SCALE = 0.2

const SETTINGS_SEARCH_SYNONYM_GROUPS = [
  [
    'shortcut',
    'shortcuts',
    'hotkey',
    'hotkeys',
    'keybinding',
    'keybindings',
    'keymap',
    'keymaps',
    'keybind',
    'keybinds'
  ],
  ['settings', 'preferences', 'options', 'config']
] as const

export function getSettingsSearchQueryAlternatives(normalizedQuery: string): readonly string[] {
  const synonymGroup = SETTINGS_SEARCH_SYNONYM_GROUPS.find((group) =>
    group.some((term) => term === normalizedQuery)
  )
  if (!synonymGroup) {
    return []
  }

  const seen = new Set([normalizedQuery])
  return synonymGroup.filter((alternative) => {
    if (seen.has(alternative)) {
      return false
    }
    seen.add(alternative)
    return true
  })
}

export function createSettingsSearchQueryCandidates<TQuery>(
  normalizedQuery: string,
  createQueryState: (query: string) => TQuery
): SettingsSearchSynonymQueryCandidate<TQuery>[] {
  return [
    { state: createQueryState(normalizedQuery), scoreScale: 1 },
    ...getSettingsSearchQueryAlternatives(normalizedQuery).map((alternative) => ({
      state: createQueryState(alternative),
      scoreScale: SETTINGS_SEARCH_SYNONYM_SCORE_SCALE
    }))
  ]
}
