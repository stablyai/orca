export function formatMemoryCompact(bytes: number, style: 'usage' | 'capacity' = 'usage'): string {
  const mb = Math.round(bytes / (1024 * 1024))
  if (mb < 1024) {
    return `${mb} MB`
  }
  const gb = bytes / (1024 * 1024 * 1024)
  if (style === 'capacity') {
    return `${Number(gb.toFixed(1))} GB`
  }
  return gb < 99.95 ? `${gb.toFixed(1)} GB` : `${Math.round(gb)} GB`
}
