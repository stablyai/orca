// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { MobileSegmentedControl } from './MobileSegmentedControl'

vi.mock('react-native', () => vi.importActual('react-native-web'))
vi.mock('../glass/LensBar', () => vi.importActual('../glass/LensBar.web'))
vi.mock('../motion/css-transition', () => vi.importActual('../motion/css-transition.web'))

it('selects focused radio and tab segments with Space without scrolling or changing Enter handling', () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const selected: string[] = []
  const segments = [{ value: 'remaining', label: 'Remaining' }]
  const render = (tabs = false, disabled = false) => {
    act(() => {
      root.render(
        <MobileSegmentedControl
          segments={segments}
          selected="used"
          onSelect={(value) => selected.push(value)}
          tabs={tabs}
          disabled={disabled}
        />
      )
    })
    const segment = container.querySelector<HTMLElement>(tabs ? '[role=tab]' : '[role=radio]')
    if (!segment) {
      throw new Error('segment missing')
    }
    segment.focus()
    return segment
  }
  const key = (segment: HTMLElement, value: string): boolean => {
    const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })
    act(() => {
      segment.dispatchEvent(event)
      segment.dispatchEvent(new KeyboardEvent('keyup', { key: value, bubbles: true }))
    })
    return event.defaultPrevented
  }

  try {
    const radio = render()
    expect(key(radio, ' ')).toBe(true)
    expect(selected).toEqual(['remaining'])
    expect(key(radio, 'Spacebar')).toBe(true)
    expect(selected).toEqual(['remaining', 'remaining'])
    key(radio, 'Enter')
    expect(selected).toEqual(['remaining', 'remaining', 'remaining'])
    expect(key(radio, 'ArrowRight')).toBe(false)
    expect(selected).toEqual(['remaining', 'remaining', 'remaining'])

    const tab = render(true)
    expect(key(tab, ' ')).toBe(true)
    expect(selected).toEqual(['remaining', 'remaining', 'remaining', 'remaining'])
    const disabled = render(true, true)
    expect(key(disabled, ' ')).toBe(false)
    expect(selected).toEqual(['remaining', 'remaining', 'remaining', 'remaining'])
  } finally {
    act(() => root.unmount())
    container.remove()
  }
})
