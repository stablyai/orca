type Listener = () => void

const widthsByTable = new Map<string, number[]>()
const listeners = new Set<Listener>()

function emit(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function subscribeMarkdownPreviewTableWidths(listener: Listener): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function markdownPreviewTableWidths(key: string): number[] | null {
  return widthsByTable.get(key) ?? null
}

export function setMarkdownPreviewTableWidths(key: string, widths: number[]): void {
  widthsByTable.set(key, widths)
  emit()
}

export function clearMarkdownPreviewTableWidths(key: string): void {
  if (widthsByTable.delete(key)) {
    emit()
  }
}

export function resetMarkdownPreviewTableWidths(): void {
  if (widthsByTable.size === 0) {
    return
  }
  widthsByTable.clear()
  emit()
}
