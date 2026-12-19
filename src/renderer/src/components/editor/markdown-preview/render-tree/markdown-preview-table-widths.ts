type Listener = () => void
type ScrollListener = (scrollLeft: number) => void

const widthsByTable = new Map<string, number[]>()
const listeners = new Set<Listener>()
const scrollLeftByTable = new Map<string, number>()
const scrollListenersByTable = new Map<string, Set<ScrollListener>>()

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

export function markdownPreviewTableScrollLeft(key: string): number {
  return scrollLeftByTable.get(key) ?? 0
}

export function setMarkdownPreviewTableScrollLeft(key: string, scrollLeft: number): void {
  const normalized = Number.isFinite(scrollLeft) && scrollLeft > 0 ? scrollLeft : 0
  if (Math.abs((scrollLeftByTable.get(key) ?? 0) - normalized) < 0.5) {
    return
  }
  scrollLeftByTable.set(key, normalized)
  const keyListeners = scrollListenersByTable.get(key)
  if (!keyListeners) {
    return
  }
  for (const listener of keyListeners) {
    listener(normalized)
  }
}

export function subscribeMarkdownPreviewTableScrollLeft(
  key: string,
  listener: ScrollListener
): () => void {
  let keyListeners = scrollListenersByTable.get(key)
  if (!keyListeners) {
    keyListeners = new Set()
    scrollListenersByTable.set(key, keyListeners)
  }
  keyListeners.add(listener)
  return () => {
    keyListeners.delete(listener)
    if (keyListeners.size === 0) {
      scrollListenersByTable.delete(key)
    }
  }
}

export function resetMarkdownPreviewTableWidths(): void {
  const hadWidths = widthsByTable.size > 0
  widthsByTable.clear()
  scrollLeftByTable.clear()
  if (hadWidths) {
    emit()
  }
}
