const PLACEHOLDER_TITLES = new Set(
  [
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
  ].map((title) => title.toLowerCase())
)

/** A saved row can carry the sidebar's untitled label instead of a real name. */
export function isPlaceholderTitle(title: string): boolean {
  const text = title.trim().toLowerCase()
  return !text || PLACEHOLDER_TITLES.has(text)
}

export function mergeThreadTitle(
  prior: { title: string; at: number } | undefined,
  row: { title: string; at: number },
  newTurn: boolean,
  named: boolean,
  standInTitle: boolean
): string {
  const keepsTitle =
    standInTitle ||
    (!!prior &&
      !named &&
      ((!isPlaceholderTitle(prior.title) && isPlaceholderTitle(row.title)) ||
        (prior.at > row.at && !newTurn)))
  return (keepsTitle && prior?.title) || row.title
}
