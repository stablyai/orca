// Keyed by durable leaf id so per-pane zoom survives TerminalPane remounts (hidden-tab parking).
const fontSizeByLeafId = new Map<string, number>()

export function getTerminalFontSizeOverride(leafId: string): number | undefined {
  return fontSizeByLeafId.get(leafId)
}

export function setTerminalFontSizeOverride(leafId: string, fontSize: number): void {
  fontSizeByLeafId.set(leafId, fontSize)
}

export function clearTerminalFontSizeOverride(leafId: string): void {
  fontSizeByLeafId.delete(leafId)
}

export function nextTerminalFontSize(
  currentSize: number,
  direction: 'in' | 'out',
  configuredStep?: number
): number {
  const step = configuredStep === 0.5 ? 0.5 : 1
  return direction === 'in' ? Math.min(32, currentSize + step) : Math.max(8, currentSize - step)
}
