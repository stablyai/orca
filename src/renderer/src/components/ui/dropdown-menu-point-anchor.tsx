import { createPortal } from 'react-dom'
import { DropdownMenuTrigger } from './dropdown-menu'

export type MenuAnchorPoint = {
  x: number
  y: number
  /** The sidebar list whose order holds while the menu is open. */
  orderHoldList?: string | null
}

/** Anchors a context menu at viewport coordinates; in body, since a transformed or contained ancestor would move it. */
export function DropdownMenuPointAnchor({
  x,
  y,
  orderHoldList
}: MenuAnchorPoint): React.ReactPortal {
  return createPortal(
    <DropdownMenuTrigger asChild>
      <button
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed size-px opacity-0"
        style={{ left: x, top: y }}
        data-order-hold-list={orderHoldList ?? undefined}
      />
    </DropdownMenuTrigger>,
    document.body
  )
}
