import { Pin, X } from 'lucide-react'

// Why the close button's own focus, not the tab's: focusing a pinned tab must not hide its pin.
const SHOW_CLOSE = 'group-hover:block group-has-[[data-tab-close-button]:focus-visible]:block'
const HIDE_PIN = 'group-hover:hidden group-has-[[data-tab-close-button]:focus-visible]:hidden'

/** A pinned tab's close button shows a pin at rest and × on tab hover or its own keyboard focus. */
export function TabCloseGlyph({ isPinned }: { isPinned: boolean }): React.JSX.Element {
  if (!isPinned) {
    return <X className="w-3 h-3" />
  }
  return (
    <>
      <Pin className={`w-3 h-3 fill-current ${HIDE_PIN}`} />
      <X className={`hidden w-3 h-3 ${SHOW_CLOSE}`} />
    </>
  )
}
