// @vitest-environment happy-dom
import { useRef, useState } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  NativeChatPaneFileDropSurface,
  useNativeChatPaneFileDropClaim
} from '@/components/native-chat/attachments/intake/NativeChatPaneFileDropSurface'
import { installOsFileDropCancellationGuard } from './os-file-drop-cancellation-guard'
import { createOsFileDropSequence, useOsFileDropOwner } from './use-os-file-drop-owner'
import { WORKSPACE_FILE_PATHS_MIME } from './workspace-file-drag'

type MockDataTransfer = {
  types: string[]
  dropEffect: DataTransfer['dropEffect']
  effectAllowed: DataTransfer['effectAllowed']
}

function createDragEvent(
  type: 'dragenter' | 'dragover' | 'dragleave',
  types: string[],
  options?: { initialDropEffect?: DataTransfer['dropEffect']; relatedTarget?: EventTarget | null }
): { event: Event; dataTransfer: MockDataTransfer } {
  const dataTransfer: MockDataTransfer = {
    types,
    dropEffect: options?.initialDropEffect ?? 'none',
    effectAllowed: 'all'
  }
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', {
    value: dataTransfer,
    configurable: true
  })
  if (options && 'relatedTarget' in options) {
    Object.defineProperty(event, 'relatedTarget', {
      value: options.relatedTarget,
      configurable: true
    })
  }
  return { event, dataTransfer }
}

function NativeChatClaimRegistrar({ disabled = false }: { disabled?: boolean }) {
  useNativeChatPaneFileDropClaim({
    destinationKey: 'chat-1',
    focusScopeKey: 'composer-1',
    disabled,
    captureExternalDrop: () => async () => {},
    onDragOverCapture: () => {},
    onDropCapture: () => {}
  })
  return null
}

function OwnerWithBubbleDragEnter({
  canAccept,
  onBubbleDragEnter,
  children
}: {
  canAccept: boolean
  onBubbleDragEnter?: (event: React.DragEvent<HTMLDivElement>) => void
  children?: React.ReactNode
}) {
  const ref = useRef<HTMLElement | null>(null)
  const [sequence] = useState(createOsFileDropSequence)
  const attach = useOsFileDropOwner(ref, {
    consumer: 'agent',
    sequence,
    canAccept,
    onDrop: () => {}
  })
  return (
    <div ref={attach} data-testid="owner-root" onDragEnter={onBubbleDragEnter}>
      {children}
    </div>
  )
}

let disposeGuard: (() => void) | null = null

afterEach(() => {
  cleanup()
  disposeGuard?.()
  disposeGuard = null
})

describe('OS file dragenter feedback and cancellation guard', () => {
  it('keeps copy dropEffect and cancels dragenter across child DOM boundaries in NativeChatPaneFileDropSurface', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { container, getByTestId } = render(
      <NativeChatPaneFileDropSurface className="relative">
        <NativeChatClaimRegistrar />
        <table>
          <tbody>
            <tr>
              <td data-testid="cell-1">Alpha</td>
              <td data-testid="cell-2">Beta</td>
            </tr>
          </tbody>
        </table>
      </NativeChatPaneFileDropSurface>
    )

    const cell1 = getByTestId('cell-1')
    const cell2 = getByTestId('cell-2')

    const enter1 = createDragEvent('dragenter', ['Files'])
    act(() => {
      cell1.dispatchEvent(enter1.event)
    })
    expect(enter1.event.defaultPrevented).toBe(true)
    expect(enter1.dataTransfer.dropEffect).toBe('copy')
    expect(container.querySelector('[data-native-chat-drop-overlay="true"]')).not.toBeNull()

    const over1 = createDragEvent('dragover', ['Files'])
    act(() => {
      cell1.dispatchEvent(over1.event)
    })
    expect(over1.event.defaultPrevented).toBe(true)
    expect(over1.dataTransfer.dropEffect).toBe('copy')

    const enter2 = createDragEvent('dragenter', ['Files'])
    act(() => {
      cell2.dispatchEvent(enter2.event)
    })
    expect(enter2.event.defaultPrevented).toBe(true)
    expect(enter2.dataTransfer.dropEffect).toBe('copy')

    const leave1 = createDragEvent('dragleave', ['Files'], { relatedTarget: cell2 })
    act(() => {
      cell1.dispatchEvent(leave1.event)
    })
    expect(container.querySelector('[data-native-chat-drop-overlay="true"]')).not.toBeNull()
  })

  it('sets dropEffect to none on dragenter when the native chat composer is disabled', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { container, getByTestId } = render(
      <NativeChatPaneFileDropSurface className="relative">
        <NativeChatClaimRegistrar disabled />
        <p data-testid="message">Hello</p>
      </NativeChatPaneFileDropSurface>
    )

    const enter = createDragEvent('dragenter', ['Files'], { initialDropEffect: 'copy' })
    act(() => {
      getByTestId('message').dispatchEvent(enter.event)
    })
    expect(enter.event.defaultPrevented).toBe(true)
    expect(enter.dataTransfer.dropEffect).toBe('none')
    expect(container.querySelector('[data-native-chat-drop-overlay="true"]')).toBeNull()
  })

  it('preserves React bubble onDragEnter handlers while keeping copy dropEffect under the document guard', () => {
    disposeGuard = installOsFileDropCancellationGuard()
    const bubbleHandler = vi.fn()

    const { getByTestId } = render(
      <OwnerWithBubbleDragEnter canAccept onBubbleDragEnter={bubbleHandler}>
        <span data-testid="child">Folder row</span>
      </OwnerWithBubbleDragEnter>
    )

    const enter = createDragEvent('dragenter', ['Files'])
    act(() => {
      getByTestId('child').dispatchEvent(enter.event)
    })
    expect(enter.event.defaultPrevented).toBe(true)
    expect(enter.dataTransfer.dropEffect).toBe('copy')
    expect(bubbleHandler).toHaveBeenCalledTimes(1)
  })

  it('preserves child React onDragEnter (e.g. FileExplorerRow) and keeps copy dropEffect even when child stops React propagation', () => {
    disposeGuard = installOsFileDropCancellationGuard()
    const rootBubble = vi.fn()
    const rowBubble = vi.fn((event: React.DragEvent<HTMLButtonElement>) => {
      event.preventDefault()
      event.stopPropagation()
    })

    const { getByTestId } = render(
      <OwnerWithBubbleDragEnter canAccept onBubbleDragEnter={rootBubble}>
        <button type="button" data-testid="row" onDragEnter={rowBubble}>
          Folder
        </button>
      </OwnerWithBubbleDragEnter>
    )

    const enter = createDragEvent('dragenter', ['Files'])
    act(() => {
      getByTestId('row').dispatchEvent(enter.event)
    })
    expect(enter.event.defaultPrevented).toBe(true)
    expect(enter.dataTransfer.dropEffect).toBe('copy')
    expect(rowBubble).toHaveBeenCalledTimes(1)
    expect(rootBubble).not.toHaveBeenCalled()
  })

  it('cancels dragenter and sets dropEffect even without the document cancellation guard installed', () => {
    const { getByTestId, rerender } = render(
      <OwnerWithBubbleDragEnter canAccept>
        <span data-testid="child">Content</span>
      </OwnerWithBubbleDragEnter>
    )

    const accepted = createDragEvent('dragenter', ['Files'])
    act(() => {
      getByTestId('child').dispatchEvent(accepted.event)
    })
    expect(accepted.event.defaultPrevented).toBe(true)
    expect(accepted.dataTransfer.dropEffect).toBe('copy')

    rerender(
      <OwnerWithBubbleDragEnter canAccept={false}>
        <span data-testid="child">Content</span>
      </OwnerWithBubbleDragEnter>
    )

    const refused = createDragEvent('dragenter', ['Files'], { initialDropEffect: 'copy' })
    act(() => {
      getByTestId('child').dispatchEvent(refused.event)
    })
    expect(refused.event.defaultPrevented).toBe(true)
    expect(refused.dataTransfer.dropEffect).toBe('none')
  })

  it('lets the nearest nested OS file drop owner decide dragenter dropEffect', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { getByTestId } = render(
      <OwnerWithBubbleDragEnter canAccept>
        <OwnerWithBubbleDragEnter canAccept={false}>
          <span data-testid="inner-refused">Inner</span>
        </OwnerWithBubbleDragEnter>
      </OwnerWithBubbleDragEnter>
    )

    const enterRefused = createDragEvent('dragenter', ['Files'], { initialDropEffect: 'copy' })
    act(() => {
      getByTestId('inner-refused').dispatchEvent(enterRefused.event)
    })
    expect(enterRefused.event.defaultPrevented).toBe(true)
    expect(enterRefused.dataTransfer.dropEffect).toBe('none')

    cleanup()

    const { getByTestId: getByTestId2 } = render(
      <OwnerWithBubbleDragEnter canAccept={false}>
        <OwnerWithBubbleDragEnter canAccept>
          <span data-testid="inner-accepted">Inner</span>
        </OwnerWithBubbleDragEnter>
      </OwnerWithBubbleDragEnter>
    )

    const enterAccepted = createDragEvent('dragenter', ['Files'])
    act(() => {
      getByTestId2('inner-accepted').dispatchEvent(enterAccepted.event)
    })
    expect(enterAccepted.event.defaultPrevented).toBe(true)
    expect(enterAccepted.dataTransfer.dropEffect).toBe('copy')
  })

  it('cancels unclaimed OS file dragenter outside any owner and sets dropEffect to none', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { getByTestId } = render(<div data-testid="outside">Chrome</div>)
    const enter = createDragEvent('dragenter', ['Files'], { initialDropEffect: 'copy' })
    act(() => {
      getByTestId('outside').dispatchEvent(enter.event)
    })

    expect(enter.event.defaultPrevented).toBe(true)
    expect(enter.dataTransfer.dropEffect).toBe('none')
  })

  it('does not interfere with internal workspace file drags on dragenter', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { getByTestId } = render(
      <OwnerWithBubbleDragEnter canAccept>
        <span data-testid="child">Row</span>
      </OwnerWithBubbleDragEnter>
    )

    const enter = createDragEvent('dragenter', ['Files', WORKSPACE_FILE_PATHS_MIME], {
      initialDropEffect: 'move'
    })
    act(() => {
      getByTestId('child').dispatchEvent(enter.event)
    })

    expect(enter.event.defaultPrevented).toBe(false)
    expect(enter.dataTransfer.dropEffect).toBe('move')
  })

  it('respects a window-capture listener that already claimed dragenter before the document guard', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const claimOnWindow = (event: DragEvent): void => {
      event.preventDefault()
      if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'link'
      }
    }
    window.addEventListener('dragenter', claimOnWindow, true)
    try {
      const { getByTestId } = render(<div data-testid="outside">Chrome</div>)
      const enter = createDragEvent('dragenter', ['Files'])
      act(() => {
        getByTestId('outside').dispatchEvent(enter.event)
      })
      expect(enter.event.defaultPrevented).toBe(true)
      expect(enter.dataTransfer.dropEffect).toBe('link')
    } finally {
      window.removeEventListener('dragenter', claimOnWindow, true)
    }
  })

  it('removes its dragenter listener when the drop owner unmounts', () => {
    disposeGuard = installOsFileDropCancellationGuard()

    const { getByTestId, rerender } = render(
      <OwnerWithBubbleDragEnter canAccept>
        <span data-testid="child">Content</span>
      </OwnerWithBubbleDragEnter>
    )

    const beforeUnmount = createDragEvent('dragenter', ['Files'])
    act(() => {
      getByTestId('child').dispatchEvent(beforeUnmount.event)
    })
    expect(beforeUnmount.dataTransfer.dropEffect).toBe('copy')

    rerender(
      <div>
        <span data-testid="child">Content</span>
      </div>
    )

    const afterUnmount = createDragEvent('dragenter', ['Files'], { initialDropEffect: 'copy' })
    act(() => {
      getByTestId('child').dispatchEvent(afterUnmount.event)
    })
    expect(afterUnmount.event.defaultPrevented).toBe(true)
    expect(afterUnmount.dataTransfer.dropEffect).toBe('none')
  })
})
