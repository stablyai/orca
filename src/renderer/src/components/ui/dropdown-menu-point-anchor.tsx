import { createPortal } from 'react-dom'
import { DropdownMenuTrigger } from './dropdown-menu'

/** Anchors a context menu at viewport coordinates; in body, since a transformed or contained ancestor would move it. */
export function DropdownMenuPointAnchor({ x, y }: { x: number; y: number }): React.ReactPortal {
  return createPortal(
    <DropdownMenuTrigger asChild>
      <button
        aria-hidden
        tabIndex={-1}
        className="pointer-events-none fixed size-px opacity-0"
        style={{ left: x, top: y }}
      />
    </DropdownMenuTrigger>,
    document.body
  )
}
