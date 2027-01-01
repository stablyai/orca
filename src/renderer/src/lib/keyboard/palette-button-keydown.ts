// Keep native button activation out of cmdk while Tab reaches the dialog focus scope.
export function handlePaletteButtonKeyDown(event: React.KeyboardEvent): void {
  if (event.key !== 'Tab') {
    event.stopPropagation()
  }
}
