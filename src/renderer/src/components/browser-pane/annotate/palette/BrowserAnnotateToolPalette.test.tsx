// @vitest-environment happy-dom
import { useEffect, useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BrowserAnnotateToolPalette } from './BrowserAnnotateToolPalette'
import { setAnnotatePalettePosition } from './annotate-palette-position-store'
import type { BrowserAnnotateTool } from './use-browser-annotate-tool-switch'

beforeEach(() => {
  setAnnotatePalettePosition({ x: 0.5, y: 0 })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function Harness(props: {
  activeTool: BrowserAnnotateTool
  onSelectTool?: (tool: BrowserAnnotateTool) => void
  onDone?: () => void
  onGrabCopy?: () => void
  onGrabScreenshot?: () => void
  grabPicked?: boolean
  canPickElements?: boolean
  unavailableReason?: string
}): React.JSX.Element {
  const boundsRef = useRef<HTMLDivElement>(null)
  // The page is already on screen before the palette opens, as in the app.
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(true), [])
  return (
    <TooltipProvider>
      <div ref={boundsRef} data-test-bounds="">
        {open ? (
          <BrowserAnnotateToolPalette
            boundsRef={boundsRef}
            pageId={null}
            ownerPageId="sample-page"
            activeTool={props.activeTool}
            onSelectTool={props.onSelectTool ?? vi.fn()}
            onDone={props.onDone ?? vi.fn()}
            canPickElements={props.canPickElements ?? true}
            unavailableReason={props.unavailableReason}
            showKeyHints
            hint="Click an element to add feedback for the agent."
            hintIsError={false}
            annotateActions={null}
            grabCopyDone={false}
            grabPicked={props.grabPicked ?? false}
            grabCanScreenshot={props.grabPicked ?? false}
            onGrabCopy={props.onGrabCopy ?? vi.fn()}
            onGrabScreenshot={props.onGrabScreenshot ?? vi.fn()}
            onDrawSlotChange={vi.fn()}
            onDrawDensityChange={vi.fn()}
          />
        ) : null}
      </div>
    </TooltipProvider>
  )
}

describe('BrowserAnnotateToolPalette', () => {
  it('marks the other tools unavailable on a failed load while Done stays usable', () => {
    render(
      <Harness activeTool="annotate" canPickElements={false} unavailableReason="Page didn't load" />
    )

    expect(screen.getByRole('button', { name: 'Grab' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('button', { name: 'Draw' }).getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('button', { name: 'Annotate' }).hasAttribute('aria-disabled')).toBe(
      false
    )
    expect(screen.getByRole('button', { name: 'Done' }).hasAttribute('disabled')).toBe(false)
  })

  it('keeps Copy and Screenshot unavailable until an element is picked', () => {
    render(<Harness activeTool="copy" />)

    expect(screen.getByRole('button', { name: 'Copy' }).hasAttribute('disabled')).toBe(true)
    expect(screen.getByRole('button', { name: 'Screenshot' }).hasAttribute('disabled')).toBe(true)
  })

  it('moves focus to the next tool button with the arrow key, wrapping at the end', () => {
    render(<Harness activeTool="draw" />)

    fireEvent.keyDown(screen.getByRole('button', { name: 'Draw' }), { key: 'ArrowRight' })

    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Grab' }))
  })

  it('takes focus off an unrelated split input on entry, while preserving a comment draft inside the pane', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(600)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(400)
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(200)
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(36)

    const externalInput = document.createElement('textarea')
    document.body.append(externalInput)
    externalInput.focus()
    expect(document.activeElement).toBe(externalInput)

    const { unmount } = render(<Harness activeTool="copy" />)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Grab' }))
    unmount()
    externalInput.remove()

    function DraftHarness(): React.JSX.Element {
      const boundsRef = useRef<HTMLDivElement>(null)
      const [open, setOpen] = useState(false)
      useEffect(() => {
        boundsRef.current?.querySelector('textarea')?.focus()
        setOpen(true)
      }, [])
      return (
        <TooltipProvider>
          <div ref={boundsRef}>
            <textarea aria-label="Comment draft" />
            {open ? (
              <BrowserAnnotateToolPalette
                boundsRef={boundsRef}
                pageId={null}
                ownerPageId="sample-page"
                activeTool="annotate"
                onSelectTool={vi.fn()}
                onDone={vi.fn()}
                canPickElements
                showKeyHints
                hint=""
                hintIsError={false}
                annotateActions={null}
                grabCopyDone={false}
                grabPicked={false}
                grabCanScreenshot={false}
                onGrabCopy={vi.fn()}
                onGrabScreenshot={vi.fn()}
                onDrawSlotChange={vi.fn()}
                onDrawDensityChange={vi.fn()}
              />
            ) : null}
          </div>
        </TooltipProvider>
      )
    }

    render(<DraftHarness />)
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Comment draft' }))
  })
})
