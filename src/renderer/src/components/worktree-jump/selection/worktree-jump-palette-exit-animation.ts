// The selection already moved on; a fading overlay would only dim the surface it revealed. Escape keeps the fade.
export function skipPaletteExitAnimation(): void {
  const elements = document.querySelectorAll<HTMLElement>('[data-command-dialog-surface="palette"]')
  for (const element of elements) {
    element.style.animation = 'none'
  }
}
