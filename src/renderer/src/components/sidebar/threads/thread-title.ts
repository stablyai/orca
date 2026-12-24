// Why: history rows written before untitled chats stopped storing a title carry the placeholder of whichever locale was active then.
const LEGACY_UNTITLED_TITLES = [
  'New thread',
  'Neuer Thread',
  'Nuevo hilo',
  'Nouveau fil',
  '新規スレッド',
  '새 스레드',
  'Nova thread',
  'Новое обсуждение',
  'Yeni ileti dizisi',
  '新討論串',
  '新对话'
]
const legacyUntitledTitles = new Set(LEGACY_UNTITLED_TITLES.map((title) => title.toLowerCase()))

export function isUntitled(title: string | undefined, untitled?: boolean, legacy = false): boolean {
  const text = title?.trim()
  if (!text) {
    return true
  }
  return untitled ?? (legacy && legacyUntitledTitles.has(text.toLowerCase()))
}

export function hasNamedTitle(
  record: { title: string; untitled?: boolean },
  currentTitle: string
): boolean {
  return record.title !== currentTitle && !isUntitled(record.title, record.untitled, true)
}

type TitleCandidate = { title: string; untitled?: boolean; at: number }

export function mergeThreadTitle(
  prior: TitleCandidate | undefined,
  row: TitleCandidate,
  choices: { newTurn: boolean; named: boolean; standInTitle: boolean }
): { title: string; untitled?: boolean } {
  const { newTurn, named, standInTitle } = choices
  const keepsTitle =
    !!prior &&
    !isUntitled(prior.title, prior.untitled, true) &&
    (standInTitle ||
      (!newTurn && isUntitled(row.title, row.untitled, true)) ||
      (prior.at > row.at && !newTurn && !named))
  return keepsTitle && prior
    ? { title: prior.title, untitled: prior.untitled }
    : { title: row.title, untitled: row.untitled }
}
