// @vitest-environment happy-dom

import { useContext } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from './confirmation-dialog'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from './confirmation-dialog-context'
import type { ConfirmationDialogRequest } from './ConfirmationDialogSurface'

// The surface is replaced by two buttons that settle the active request, like the dialog's own buttons.
vi.mock('./ConfirmationDialogSurface', () => ({
  ConfirmationDialogSurface: ({
    activeRequest,
    onSettle
  }: {
    activeRequest: ConfirmationDialogRequest | null
    onSettle: (
      request: ConfirmationDialogRequest,
      confirmed: boolean,
      dontAskAgain: boolean,
      fields: Record<string, string>
    ) => void
  }) =>
    activeRequest ? (
      <div>
        <button onClick={() => onSettle(activeRequest, true, false, {})}>Confirm</button>
        <button onClick={() => onSettle(activeRequest, false, false, {})}>Cancel</button>
      </div>
    ) : null
}))

afterEach(() => {
  cleanup()
})

function mountProvider(): { confirm: () => ConfirmationDialogContextValue } {
  let confirm: ConfirmationDialogContextValue | null = null
  function Capture(): null {
    confirm = useContext(ConfirmationDialogContext)
    return null
  }
  render(
    <ConfirmationDialogProvider>
      <Capture />
    </ConfirmationDialogProvider>
  )
  return {
    confirm: () => {
      if (!confirm) {
        throw new Error('no confirmation context')
      }
      return confirm
    }
  }
}

/** Counts abort listeners currently attached to `signal`. */
function trackAbortListeners(signal: AbortSignal): () => number {
  const live = new Set<EventListenerOrEventListenerObject>()
  const add = signal.addEventListener.bind(signal)
  const remove = signal.removeEventListener.bind(signal)
  vi.spyOn(signal, 'addEventListener').mockImplementation((type, listener, options) => {
    if (listener) {
      live.add(listener)
    }
    add(type, listener, options)
  })
  vi.spyOn(signal, 'removeEventListener').mockImplementation((type, listener, options) => {
    if (listener) {
      live.delete(listener)
    }
    remove(type, listener, options)
  })
  return () => live.size
}

describe('ConfirmationDialogProvider', () => {
  it('releases a request’s abort handler when it is answered, across repeated Confirm and Cancel', async () => {
    const { confirm } = mountProvider()
    const longLived = new AbortController()
    const liveListeners = trackAbortListeners(longLived.signal)
    for (let round = 0; round < 6; round += 1) {
      let answer!: Promise<boolean>
      act(() => {
        answer = confirm()({
          title: `Discard ${round}?`,
          confirmLabel: 'Discard',
          signal: longLived.signal
        })
      })
      expect(liveListeners()).toBe(1)
      const button = await screen.findByRole('button', { name: round % 2 ? 'Cancel' : 'Confirm' })
      act(() => button.click())
      expect(await answer).toBe(round % 2 === 0)
      expect(liveListeners()).toBe(0)
    }
  })

  it('still cancels an open request when its signal aborts', async () => {
    const { confirm } = mountProvider()
    const controller = new AbortController()
    let answer!: Promise<boolean>
    act(() => {
      answer = confirm()({ title: 'Discard?', confirmLabel: 'Discard', signal: controller.signal })
    })
    await screen.findByRole('button', { name: 'Confirm' })
    act(() => controller.abort())
    expect(await answer).toBe(false)
    expect(screen.queryByRole('button', { name: 'Confirm' })).toBeNull()
  })
})
