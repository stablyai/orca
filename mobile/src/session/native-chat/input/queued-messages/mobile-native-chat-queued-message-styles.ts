// Keep 44pt targets inside the parent row because Android drops outside touches.
export const QUEUE_ICON_COLUMN = 44
export const QUEUE_ICON_SIZE = 16

// The queue card above the composer. Paper says nothing about it; it is drawn in Paper tokens on the
// composer's own card surface and 1 pt separator edge.
export const QUEUE_CLASS = {
  // On the composer's 12 pt edges; with the composer's own 6 pt top inset, an 8 pt gap.
  list: 'mx-3 mt-1 mb-0.5',
  // Full editors and menus scroll above the ordinary composer instead of tucking under it.
  listInline: 'mx-3 mt-1 mb-0.5 min-h-0 shrink',
  // Above a prompt card: a closed box of its own, matching the card's inset.
  listClosed: 'mx-2 mb-1.5 min-h-0 shrink',
  box: 'overflow-hidden rounded-lg border border-separator bg-card',
  boxInline: 'min-h-0 shrink overflow-hidden rounded-lg border border-separator bg-card',
  // Above a prompt card it takes the card's own radius.
  boxClosed: 'min-h-0 shrink overflow-hidden rounded-xl border border-separator bg-card',
  header: 'min-h-9 flex-row items-center',
  headerFold: 'min-h-9 min-w-0 flex-1 flex-row items-center gap-1 pl-3',
  // The fold chevron takes ⋯'s 44 column, so their centres line up.
  foldChevron: 'min-h-9 w-11 items-center justify-center',
  // Header actions wrap onto their own line at large text sizes.
  headerActionsLine: 'flex-row flex-wrap justify-end gap-1 px-1',
  card: 'min-h-11',
  divided: 'border-t-[0.5px] border-separator',
  // The icons own the right inset: ⋯ ends at the card's edge, in the chevron's column.
  row: 'min-h-13 flex-row items-center gap-1 py-2 pl-3',
  // The grip takes the leading inset, so the row starts at its edge.
  rowWithHandle: 'min-h-13 flex-row items-center gap-1.5 py-2',
  textColumn: 'min-w-0 flex-1 gap-0.5',
  metaLine: 'min-w-0 flex-row items-center gap-1',
  expandedBody: 'px-3 pb-2',
  editorHeading: 'flex-row flex-wrap items-center gap-1'
} as const
