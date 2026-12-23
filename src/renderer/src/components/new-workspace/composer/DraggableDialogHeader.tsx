import type React from 'react'
import { DialogHeader } from '@/components/ui/dialog'

/** Moves the dialog by its margins, leaving the centering translate and open animation alone. */
function startDialogDrag(event: React.PointerEvent<HTMLElement>): void {
  const handle = event.currentTarget
  const dialog = handle.closest<HTMLElement>('[data-slot="dialog-content"]')
  if (event.button !== 0 || !dialog) {
    return
  }
  event.preventDefault()
  handle.setPointerCapture(event.pointerId)
  const { clientX, clientY } = event
  const rect = dialog.getBoundingClientRect()
  const marginLeft = Number.parseFloat(dialog.style.marginLeft) || 0
  const marginTop = Number.parseFloat(dialog.style.marginTop) || 0
  // Clamped so the dialog never leaves the window.
  const clamp = (delta: number, min: number, max: number): number =>
    Math.min(Math.max(delta, min), max)
  const move = (next: PointerEvent): void => {
    dialog.style.marginLeft = `${marginLeft + clamp(next.clientX - clientX, -rect.left, window.innerWidth - rect.right)}px`
    dialog.style.marginTop = `${marginTop + clamp(next.clientY - clientY, -rect.top, window.innerHeight - rect.bottom)}px`
  }
  handle.addEventListener('pointermove', move)
  handle.addEventListener(
    'lostpointercapture',
    () => handle.removeEventListener('pointermove', move),
    { once: true }
  )
}

export function DraggableDialogHeader({
  children
}: {
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <DialogHeader
      className="cursor-grab select-none active:cursor-grabbing"
      onPointerDown={startDialogDrag}
    >
      {children}
    </DialogHeader>
  )
}
