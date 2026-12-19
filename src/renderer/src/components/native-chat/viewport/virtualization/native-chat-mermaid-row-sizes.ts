// A row whose drawn diagrams (Mermaid, Typst) change (source text <-> drawn or placeholder, or a Typst redraw) resizes once; virtual lists must absorb it even while the reader scrolls up.
import type { VirtualItem } from '@tanstack/react-virtual'
import { readMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'

type RowKey = VirtualItem['key']

export type MermaidRowSizeTracker = {
  /** Call on every row measurement; keyed by row so a remounted row still compares against what the list last sized. */
  noteMeasurement: (rowKey: RowKey, row: Element, sizeChanged: boolean) => void
  diagramCountChanged: (rowKey: RowKey) => boolean
  retain: (keys: ReadonlySet<RowKey>) => void
}

// The source-text fallback has no SVG; placeholders and drawn diagrams both have their final size. Only root SVGs count, since Mermaid nests SVGs for icon shapes.
// A Typst block redraws itself at another size while its count stays, so its sizes count too.
function sizedDiagrams(row: Element): string {
  const diagrams = row.querySelectorAll(
    '.mermaid-block > svg, [data-native-chat-typst-drawing] > img'
  )
  return Array.from(diagrams, (diagram) =>
    diagram instanceof HTMLImageElement
      ? `${diagram.getAttribute('width')}x${diagram.getAttribute('height')}`
      : 'mermaid'
  ).join()
}

export function createMermaidRowSizeTracker(): MermaidRowSizeTracker {
  const sizedAtLastResize = new Map<RowKey, { sized: string; viewEpoch: number }>()
  const changed = new Set<RowKey>()
  return {
    noteMeasurement(rowKey, row, sizeChanged) {
      const baseline = sizedAtLastResize.get(rowKey)
      if (baseline !== undefined && !sizeChanged) {
        return
      }
      const viewEpoch = readMermaidViewEpoch()
      // No diagram has switched views since this row was counted, so its count still holds.
      if (baseline?.viewEpoch === viewEpoch) {
        changed.delete(rowKey)
        return
      }
      const sized = sizedDiagrams(row)
      if (baseline !== undefined && sized !== baseline.sized) {
        changed.add(rowKey)
      } else {
        changed.delete(rowKey)
      }
      sizedAtLastResize.set(rowKey, { sized, viewEpoch })
    },
    diagramCountChanged: (rowKey) => changed.has(rowKey),
    retain(keys) {
      for (const key of sizedAtLastResize.keys()) {
        if (!keys.has(key)) {
          sizedAtLastResize.delete(key)
          changed.delete(key)
        }
      }
    }
  }
}
