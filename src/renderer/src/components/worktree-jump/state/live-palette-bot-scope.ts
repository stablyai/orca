/** The open palette's bot scope; null while no palette is showing. */
export type LivePaletteBotScope = { scoped: boolean; narrowToBots: () => void }

// Outside modalData, where a write would restart the palette session and drop what was typed.
let live: LivePaletteBotScope | null = null

export function readLivePaletteBotScope(): LivePaletteBotScope | null {
  return live
}

export function publishLivePaletteBotScope(next: LivePaletteBotScope | null): void {
  live = next
}
