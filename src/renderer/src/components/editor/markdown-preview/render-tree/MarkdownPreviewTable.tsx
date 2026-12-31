import { useLayoutEffect, useRef } from 'react'
import type { ExtraProps } from 'react-markdown'

// Scroll events of synced pieces arrive a frame late; without this they would undo newer scrolling.
const syncedScrollLeft = new WeakMap<Element, number>()

function tablePieces(scroller: HTMLElement): HTMLElement[] {
  const key = scroller.dataset.previewTableKey
  const body = key && scroller.closest('.markdown-body')
  return body
    ? [
        ...body.querySelectorAll<HTMLElement>(
          `.markdown-table-scroll[data-preview-table-key="${key}"]`
        )
      ].filter((piece) => piece !== scroller)
    : []
}

function syncScrollLeft(scroller: HTMLElement, left: number): void {
  const previous = scroller.scrollLeft
  scroller.scrollLeft = left
  if (scroller.scrollLeft !== previous) {
    syncedScrollLeft.set(scroller, scroller.scrollLeft)
  }
}

function syncTablePieces({ currentTarget }: React.UIEvent<HTMLElement>): void {
  const left = currentTarget.scrollLeft
  const isEcho = syncedScrollLeft.get(currentTarget) === left
  syncedScrollLeft.delete(currentTarget)
  if (!isEcho) {
    tablePieces(currentTarget).forEach((piece) => syncScrollLeft(piece, left))
  }
}

export function MarkdownPreviewTable({
  node,
  ...props
}: React.ComponentProps<'table'> & ExtraProps): React.JSX.Element {
  const scrollerRef = useRef<HTMLDivElement>(null)
  const pieceKey = node?.properties.dataPreviewTableKey
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    const scrolled = scroller && tablePieces(scroller).find((piece) => piece.scrollLeft > 0)
    if (scrolled) {
      syncScrollLeft(scroller, scrolled.scrollLeft)
    }
  }, [pieceKey])
  return (
    <div
      ref={scrollerRef}
      className="markdown-table-scroll scrollbar-sleek"
      data-preview-table-key={pieceKey}
      onScroll={pieceKey === undefined ? undefined : syncTablePieces}
    >
      <table {...props} />
    </div>
  )
}
