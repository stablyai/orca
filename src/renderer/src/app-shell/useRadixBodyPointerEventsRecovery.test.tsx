// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useRadixBodyPointerEventsRecovery } from './useRadixBodyPointerEventsRecovery'

function Harness() {
  useRadixBodyPointerEventsRecovery()
  return null
}

function mountPortalSlot(slot: string, state: 'open' | 'closed'): HTMLDivElement {
  const el = document.createElement('div')
  el.setAttribute('data-slot', slot)
  el.setAttribute('data-state', state)
  document.body.append(el)
  return el
}

describe('useRadixBodyPointerEventsRecovery', () => {
  let rafQueue: FrameRequestCallback[] = []

  beforeEach(() => {
    rafQueue = []
    document.body.innerHTML = ''
    document.body.style.pointerEvents = ''
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    document.body.style.pointerEvents = ''
    vi.unstubAllGlobals()
  })

  const flushRaf = async (): Promise<void> => {
    await Promise.resolve()
    const callbacks = rafQueue.splice(0)
    for (const cb of callbacks) {
      cb(performance.now())
    }
  }

  it.each(['select-content', 'command-dialog-content'])(
    'preserves body pointer-events lock while %s is open',
    async (slot) => {
      render(<Harness />)
      await flushRaf()

      const portal = mountPortalSlot(slot, 'open')
      document.body.style.pointerEvents = 'none'
      await flushRaf()

      expect(document.body.style.pointerEvents).toBe('none')

      portal.remove()
      await flushRaf()

      expect(document.body.style.pointerEvents).toBe('')
    }
  )

  it('preserves body pointer-events lock for modal DropdownMenu but clears stale locks for modal={false}', async () => {
    const { rerender } = render(
      <>
        <Harness />
        <DropdownMenu open>
          <DropdownMenuContent>
            <DropdownMenuItem>Action</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
    await flushRaf()

    document.body.style.pointerEvents = 'none'
    await flushRaf()
    expect(document.body.style.pointerEvents).toBe('none')

    rerender(
      <>
        <Harness />
        <DropdownMenu modal={false} open>
          <DropdownMenuContent>
            <DropdownMenuItem>Action</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    )
    await flushRaf()

    document.body.style.pointerEvents = 'none'
    await flushRaf()
    expect(document.body.style.pointerEvents).toBe('')
  })

  it('clears stale body pointer-events lock when select-content is closed or non-modal overlay is open', async () => {
    render(<Harness />)
    await flushRaf()

    const closedSelect = mountPortalSlot('select-content', 'closed')
    document.body.style.pointerEvents = 'none'
    await flushRaf()

    expect(document.body.style.pointerEvents).toBe('')
    closedSelect.remove()

    const popover = mountPortalSlot('popover-content', 'open')
    document.body.style.pointerEvents = 'none'
    await flushRaf()

    expect(document.body.style.pointerEvents).toBe('')
    popover.remove()
  })
})
