import { useEffect } from 'react'
import { toast } from 'sonner'
import { Toaster } from '@/components/ui/sonner'
import type { StarNagShowPayload } from '../../../../preload/api/onboarding/onboarding-api'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { StarNagToastHost } from './StarNagToastHost'

/** Main asks for the star prompt as a toast as soon as the host listens. */
function setup(): void {
  window.api.starNag.onShow = (callback: (payload?: StarNagShowPayload) => void) => {
    const timer = setTimeout(() => callback({ mode: 'gh', surface: 'toast', promptId: 1 }), 0)
    return () => clearTimeout(timer)
  }
}

/** The real host over a status bar, as the toast appears in the app's corner. */
function Corner({ stacked = false }: { stacked?: boolean }): React.JSX.Element {
  // Issued before the toast's chunk resolves, so the star prompt lands in front of it.
  useEffect(() => {
    if (!stacked) {
      return
    }
    const id = 'fixture-star-hover-other'
    toast('Copied demo-branch to the clipboard', { id, duration: Infinity })
    return () => {
      toast.dismiss(id)
    }
  }, [stacked])
  // transform pins the app's fixed-position toaster to this frame instead of the viewport.
  return (
    <div
      className={`relative overflow-hidden bg-background ${stacked ? 'h-72' : 'h-56'}`}
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="absolute inset-x-0 bottom-0 h-10 border-t border-border bg-sidebar" />
      <Toaster />
      <StarNagToastHost />
    </div>
  )
}

// Scenes for tests/component-fixtures/toast-hover.spec.ts, hovered with a real pointer at a 600px
// viewport (the narrowest main window, where the toaster switches to its narrow layout).
export const corner = defineFixture({ width: 600, setup, render: () => <Corner /> })

/** Another toast was already up when the star prompt arrived, so it sits in front of it. */
export const stacked = defineFixture({ width: 600, setup, render: () => <Corner stacked /> })
