// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatNewRowsMarker } from './NativeChatNewRowsMarker'
import type { NativeChatNewRowsMarkerState } from './native-chat-new-rows-marker'

afterEach(cleanup)

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()))

function arrivingMarker(
  arriving: boolean,
  onArrived: () => void,
  actedSinceArrival: () => boolean = () => false
): NativeChatNewRowsMarkerState {
  return {
    key: 'row',
    place: 'above-row',
    arriving,
    onArrived,
    onDismiss: () => {},
    actedSinceArrival
  }
}

// Why: the window takes the click that brings it back, and that press can land just after focus
// returns; the reveal waits a frame so the press can end the arrival before the view moves.
it('reveals on the frame after the reader returns', async () => {
  const onArrived = vi.fn()
  const readerAtEnd = vi.fn(() => false)
  render(
    <NativeChatNewRowsMarker
      marker={arrivingMarker(true, onArrived)}
      readerAtEnd={readerAtEnd}
      onReveal={() => {}}
    />
  )
  expect(onArrived).not.toHaveBeenCalled()
  await nextFrame()
  expect(onArrived).toHaveBeenCalledOnce()
  expect(readerAtEnd).toHaveBeenCalled()
})

it('does not reveal once a press in that frame has ended the arrival', async () => {
  const onArrived = vi.fn()
  const readerAtEnd = vi.fn(() => true)
  const onReveal = vi.fn()
  const view = render(
    <NativeChatNewRowsMarker
      marker={arrivingMarker(true, onArrived)}
      readerAtEnd={readerAtEnd}
      onReveal={onReveal}
    />
  )
  view.rerender(
    <NativeChatNewRowsMarker
      marker={arrivingMarker(false, onArrived)}
      readerAtEnd={readerAtEnd}
      onReveal={onReveal}
    />
  )
  await nextFrame()
  expect(onArrived).not.toHaveBeenCalled()
  expect(readerAtEnd).not.toHaveBeenCalled()
  expect(onReveal).not.toHaveBeenCalled()
})

// A press a visual's frame reports renders at default priority, so it may not end the arrival before the frame.
it('does not reveal after a press counted before the frame, even before it renders', async () => {
  let acted = false
  const onArrived = vi.fn()
  const readerAtEnd = vi.fn(() => true)
  render(
    <NativeChatNewRowsMarker
      marker={arrivingMarker(true, onArrived, () => acted)}
      readerAtEnd={readerAtEnd}
      onReveal={() => {}}
    />
  )
  acted = true
  await nextFrame()
  expect(onArrived).toHaveBeenCalledOnce()
  expect(readerAtEnd).not.toHaveBeenCalled()
})
