export type PaletteScope = 'all' | 'bots'

// The opening's modalData keeps only its seed; writing the live scope there would restart the session.
let livePaletteScope: PaletteScope = 'all'

export function readLivePaletteScope(): PaletteScope {
  return livePaletteScope
}

export function publishLivePaletteScope(scope: PaletteScope): void {
  livePaletteScope = scope
}
