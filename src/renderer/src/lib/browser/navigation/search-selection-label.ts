const SEARCH_LABEL_MAX_CHARS = 32

/** A selection as a "Search … for “…”" menu row shows it: one line, cut to fit. */
export function searchLabelText(selection: string): string {
  const collapsed = selection.replace(/\s+/g, ' ').trim()
  return collapsed.length > SEARCH_LABEL_MAX_CHARS
    ? `${collapsed.slice(0, SEARCH_LABEL_MAX_CHARS - 1)}…`
    : collapsed
}
