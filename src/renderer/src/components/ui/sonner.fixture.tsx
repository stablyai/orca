import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { Input } from './input'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from './sheet'
import { Toaster, TRAILING_ACTIONS_CLASS_NAMES } from './sonner'

const DRAFT = 'Unsaved sheet draft'

function OlderToastOverModalSheet(): React.JSX.Element {
  const [sheetOpen, setSheetOpen] = useState(false)
  const [draft, setDraft] = useState(DRAFT)
  useEffect(() => {
    // Raised before the sheet opens, like a persistent notice that predates the modal.
    toast.warning('A device tried to connect but is not paired', {
      id: 'older-persistent-toast',
      duration: Number.POSITIVE_INFINITY,
      action: { label: 'Open Mobile Settings', onClick: () => setDraft('') }
    })
    // Open after the toast has rendered, so it predates the modal.
    const openTimer = window.setTimeout(() => setSheetOpen(true), 300)
    return () => {
      window.clearTimeout(openTimer)
      toast.dismiss('older-persistent-toast')
    }
  }, [])
  return (
    <>
      <div className="h-[420px]" />
      <Toaster closeButton toastOptions={{ className: 'font-sans text-sm' }} />
      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>Task details</SheetTitle>
            <SheetDescription>
              An unsaved edit stays put while toasts are dismissed.
            </SheetDescription>
          </SheetHeader>
          <div className="px-4">
            <Input
              data-fixture-draft
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
  const deadline = performance.now() + 3000
  while (!check()) {
    if (performance.now() > deadline) {
      throw new Error(`Timed out waiting for ${label}`)
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

function assert(condition: boolean, message: string): void {
  if (!condition) {
    throw new Error(message)
  }
}

const toasterZIndex = (): number =>
  Number(getComputedStyle(document.querySelector('[data-sonner-toaster]')!).zIndex)

/** Behind a modal Sheet the older toast is dimmed and inert; a press brings it forward and its
 *  close dismisses only the toast, keeping the sheet's draft and focus. */
export const olderToastBehindModalSheet = defineFixture({
  width: 900,
  render: () => <OlderToastOverModalSheet />,
  interact: async () => {
    const draft = (): HTMLInputElement | null =>
      document.querySelector<HTMLInputElement>('[data-fixture-draft]')
    const toastElement = (): Element | null => document.querySelector('[data-sonner-toast]')
    await waitFor(
      () => draft() !== null && document.body.hasAttribute('data-modal-overlay-open'),
      'the modal sheet'
    )
    await waitFor(() => toastElement()?.getAttribute('data-mounted') === 'true', 'the toast')
    draft()!.focus()
    assert(toasterZIndex() === 49, 'an older toast should sit behind the sheet backdrop')

    const action = toastElement()!.querySelector<HTMLElement>('[data-button]')!
    action.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    assert(draft()?.value === DRAFT, 'a lowered toast action must not run')

    const overlay = document.querySelector<HTMLElement>("[data-slot='sheet-overlay']")!
    const rect = toastElement()!.getBoundingClientRect()
    overlay.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        cancelable: true,
        pointerType: 'mouse',
        clientX: rect.left + rect.width / 2,
        clientY: rect.top + rect.height / 2
      })
    )
    await waitFor(() => toasterZIndex() === 60, 'the press to bring the toast forward')
    assert(
      document.querySelector("[data-slot='sheet-content'][data-state='open']") !== null,
      'the press must not dismiss the sheet'
    )

    const close = toastElement()!.querySelector<HTMLElement>('[data-close-button]')!
    close.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'mouse' }))
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await waitFor(() => toastElement() === null, 'the toast to be dismissed')
    assert(
      document.querySelector("[data-slot='sheet-content'][data-state='open']") !== null,
      'the sheet should stay open'
    )
    assert(draft()?.value === DRAFT, 'the sheet draft should survive')
    assert(document.activeElement === draft(), 'focus should stay in the sheet draft')
  }
})

type DemoToast = () => void

const noop = (): void => {}
const DEMO_TOASTS: Record<string, DemoToast> = {
  error: () =>
    toast.error("Couldn't open Home", {
      id: 'demo-error',
      description: 'Its folder was moved or deleted.'
    }),
  long: () =>
    toast.error("Couldn't reconnect to the build server after it went to sleep", {
      id: 'demo-long',
      description: 'Retrying in 30 seconds.'
    }),
  retry: () =>
    toast.error("Couldn't sync garden-planner", {
      id: 'demo-retry',
      description: "The remote didn't respond.",
      action: { label: 'Retry', onClick: noop }
    }),
  copied: () => toast.success('Link copied', { id: 'demo-copied' }),
  loading: () => toast.loading('Cloning garden-planner…', { id: 'demo-loading' }),
  choice: () =>
    toast.warning('Sync the terminal theme with Orca?', {
      id: 'demo-choice',
      description: 'Uses the same colors in every new session.',
      classNames: TRAILING_ACTIONS_CLASS_NAMES,
      action: { label: 'Sync theme', onClick: noop },
      cancel: { label: 'No thanks', onClick: noop }
    }),
  plain: () => toast('Saved draft-notes.md', { id: 'demo-plain' })
}

/** Issues the named toasts oldest first, so the last one sits in front, and keeps them up. */
function ToastCorner({
  names,
  expand = false
}: {
  names: (keyof typeof DEMO_TOASTS)[]
  expand?: boolean
}): React.JSX.Element {
  useEffect(() => {
    for (const name of names) {
      DEMO_TOASTS[name]!()
    }
    return () => {
      toast.dismiss()
    }
  }, [names])
  // transform pins the fixed-position toaster to this frame instead of the viewport.
  return (
    <div
      className="relative h-[520px] overflow-hidden bg-background"
      style={{ transform: 'translateZ(0)' }}
    >
      <div className="absolute inset-x-0 bottom-0 h-10 border-t border-border bg-sidebar" />
      <Toaster
        closeButton
        expand={expand}
        duration={Number.POSITIVE_INFINITY}
        toastOptions={{ className: 'font-sans text-sm' }}
      />
    </div>
  )
}

const GALLERY: (keyof typeof DEMO_TOASTS)[] = ['error', 'long', 'retry', 'copied']
const STACK: (keyof typeof DEMO_TOASTS)[] = ['error', 'retry', 'copied']
const KINDS: (keyof typeof DEMO_TOASTS)[] = ['plain', 'choice', 'loading']

/** Compact row: error with a body, a long title, an inline Retry and a "Link copied" pill, fanned out. */
export const compactRow600 = defineFixture({
  width: 600,
  render: () => <ToastCorner names={GALLERY} expand />
})
export const compactRow800 = defineFixture({
  width: 800,
  render: () => <ToastCorner names={GALLERY} expand />
})
export const compactRow1280 = defineFixture({
  width: 1280,
  render: () => <ToastCorner names={GALLERY} expand />
})

/** Three toasts folded behind the newest; the peeks take the front toast's width. */
export const compactStackFolded = defineFixture({
  width: 600,
  render: () => <ToastCorner names={STACK} />
})
export const compactStackExpanded = defineFixture({
  width: 600,
  render: () => <ToastCorner names={STACK} expand />
})

/** The other shapes: no icon, a two-way choice under the copy, and loading (no close button). */
export const compactKinds = defineFixture({
  width: 800,
  render: () => <ToastCorner names={KINDS} expand />
})
