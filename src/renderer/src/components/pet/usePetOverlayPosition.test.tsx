// @vitest-environment happy-dom
import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { saveStoredPosition, usePetOverlayPosition } from './usePetOverlayPosition'
import { usePetPointerInteraction } from './usePetPointerInteraction'

function PetPositionHarness(): React.JSX.Element {
  const { preferredPosition, position, moveTo } = usePetOverlayPosition(180)
  const { handlers } = usePetPointerInteraction(position, moveTo)
  return (
    <div
      data-testid="pet"
      data-preferred={JSON.stringify(preferredPosition)}
      style={{ left: position.x, top: position.y }}
      {...handlers}
    />
  )
}

function resizeViewport(width: number, height: number): void {
  Object.defineProperty(window, 'innerWidth', { value: width, configurable: true })
  Object.defineProperty(window, 'innerHeight', { value: height, configurable: true })
  window.dispatchEvent(new Event('resize'))
}

function drag(pet: HTMLElement, from: [number, number], to: [number, number]): void {
  const pointer = { pointerId: 1, button: 0 }
  fireEvent.pointerDown(pet, { ...pointer, clientX: from[0], clientY: from[1] })
  fireEvent.pointerMove(pet, { ...pointer, clientX: to[0], clientY: to[1] })
  fireEvent.pointerUp(pet, { ...pointer, clientX: to[0], clientY: to[1] })
}

it('clamps the drop point only for rendering and commits moves only past the drag threshold', () => {
  saveStoredPosition({ x: 1700, y: 900 })
  resizeViewport(800, 600)
  render(<PetPositionHarness />)
  const pet = screen.getByTestId('pet')
  const rendered = (): [string, string] => [pet.style.left, pet.style.top]
  const preferred = (): unknown => JSON.parse(pet.dataset.preferred ?? 'null')
  expect(rendered()).toEqual(['620px', '420px'])

  act(() => resizeViewport(1920, 1080))
  expect(rendered()).toEqual(['1700px', '900px'])

  act(() => resizeViewport(800, 600))
  expect(rendered()).toEqual(['620px', '420px'])
  expect(preferred()).toEqual({ x: 1700, y: 900 })

  drag(pet, [700.4, 500.6], [701.7, 499.3])
  expect(preferred()).toEqual({ x: 1700, y: 900 })

  drag(pet, [700, 500], [980, 180])
  act(() => resizeViewport(1920, 1080))
  expect(rendered()).toEqual(['620px', '100px'])
})
