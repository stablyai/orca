import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PdfOutlinePanel } from './PdfOutlinePanel'
import type { PdfOutlineItem } from './pdf-outline'

const items: PdfOutlineItem[] = [
  { id: '0', title: 'Introduction', pageNumber: 1, children: [] },
  {
    id: '1',
    title: 'Planning your route',
    pageNumber: 3,
    children: [
      { id: '1.0', title: 'Reading the trail map', pageNumber: 4, children: [] },
      {
        id: '1.1',
        title: 'Checking trail conditions before departure',
        pageNumber: 6,
        children: []
      }
    ]
  },
  {
    id: '2',
    title: 'Reference material',
    children: [
      { id: '2.0', title: 'Trail distances', pageNumber: 9, children: [] },
      { id: '2.1', title: '', children: [] }
    ]
  }
]

function ReaderWithBookmarks({ overlay }: { overlay: boolean }): React.JSX.Element {
  return (
    <div className="relative flex h-80 overflow-hidden border bg-muted">
      <PdfOutlinePanel
        id="fixture-bookmarks"
        open
        overlay={overlay}
        items={items}
        activeId="1.0"
        onClose={() => {}}
        onNavigate={() => {}}
      />
      <article className="mx-auto mt-4 w-full max-w-96 self-start bg-editor-surface px-8 py-6 text-foreground shadow-xs">
        <div className="text-xs text-muted-foreground">Cedar Ridge Trail Guide</div>
        <h1 className="my-4 text-xl font-semibold">Reading the trail map</h1>
        <p className="text-sm leading-relaxed">
          Trail markers correspond to junctions on the map. Check the marker at each junction before
          choosing the next segment, especially where two trails share a route.
        </p>
      </article>
    </div>
  )
}

export const docked = defineFixture({
  width: 760,
  render: () => <ReaderWithBookmarks overlay={false} />
})
export const overlay = defineFixture({ width: 384, render: () => <ReaderWithBookmarks overlay /> })
