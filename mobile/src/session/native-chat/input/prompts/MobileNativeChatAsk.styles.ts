/** The radio, and the title's glyph above it, in one slot so their centres line up. */
export const PROMPT_CARD_MARK_SLOT = 20
export const TITLE_GLYPH_SIZE = 20

// One card for every question and approval: a title row, one inset group of rows, Not now (+ Send).
// Paper says nothing about this card; it is drawn in Paper tokens on the composer's own surface.
export const ASK_CLASS = {
  // Floats where the composer was, at the composer's inset and with its surface.
  card: 'mx-3 mb-1.5 min-h-0 shrink overflow-hidden rounded-xl border border-separator bg-card',
  tabs: 'grow-0 border-b-[0.5px] border-separator pt-2',
  tabsContent: 'items-center gap-1 px-3',
  tab: 'min-h-9 flex-row items-center gap-1 border-b-2 px-2 py-1',
  scroll: 'px-3 pt-3',
  // A glyph and the question, the glyph over the rows' radios and the text on their text edge.
  titleRow: 'min-h-8 flex-row items-start gap-3 px-4 py-1.5',
  titleMark: 'h-5.5 w-5 items-center justify-center',
  // Under the title, on its text edge (16 + 20 + 12): what the card adds before its rows.
  context: 'gap-1.5 pr-4 pl-12',
  // A soft inset group that reads on the card in both schemes.
  group: 'mt-2 overflow-hidden rounded-lg bg-fill',
  row: 'min-h-12 flex-row items-center gap-3 px-4 py-2',
  rowTwoLine: 'min-h-15',
  rowBody: 'min-w-0 flex-1 gap-0.5',
  // Off a sheet, a field takes the soft fill that reads on any surface.
  other: 'mt-2 bg-fill',
  // Not now sits on the glyph and radio column (12 + 16).
  footer: 'mt-3 min-h-12 flex-row items-center justify-between gap-2 pr-3 pb-3 pl-7'
} as const
