// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatEffortSlider, type NativeChatEffortStop } from './NativeChatEffortSlider'
import { effortSliderLevels } from './native-chat-effort-levels'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const level = (value: string) => ({ value, label: value })
const STOPS: NativeChatEffortStop[] = ['low', 'medium', 'high', 'xhigh', 'max'].map(level)

function renderSlider(props: Partial<Parameters<typeof NativeChatEffortSlider>[0]> = {}) {
  const onValueChange = vi.fn()
  render(
    <NativeChatEffortSlider
      stops={STOPS}
      value="medium"
      onValueChange={onValueChange}
      ariaLabel="Effort"
      emptyReason="No effort levels"
      labelSizers={[]}
      {...props}
    />
  )
  return { onValueChange, slider: screen.getByRole('slider', { name: 'Effort' }) }
}

it('orders each agent’s levels into stops, with the agent default first and Ultracode apart', () => {
  const claude = effortSliderLevels(
    ['max', 'default', 'ultracode', 'low', 'xhigh', 'medium', 'high'].map(level)
  )
  expect(claude.stops.map((stop) => stop.value)).toEqual([
    'default',
    'low',
    'medium',
    'high',
    'xhigh',
    'max'
  ])
  expect(claude.ultracode?.value).toBe('ultracode')
  // Agents may report levels highest-first.
  const codex = effortSliderLevels(['xhigh', 'high', 'medium', 'low'].map(level))
  expect(codex.stops.map((stop) => stop.value)).toEqual(['low', 'medium', 'high', 'xhigh'])
  expect(codex.ultracode).toBeUndefined()
  expect(effortSliderLevels(['low', 'high'].map(level)).stops).toHaveLength(2)
  expect(effortSliderLevels([]).stops).toHaveLength(0)
})

it('draws one stop per level and reports the level as its value text', () => {
  const { slider } = renderSlider()
  expect(slider.querySelectorAll('[data-effort-stop]')).toHaveLength(5)
  expect(slider.getAttribute('aria-valuenow')).toBe('1')
  expect(slider.getAttribute('aria-valuemax')).toBe('4')
  expect(slider.getAttribute('aria-valuetext')).toBe('medium')
})

it('steps with the arrow keys and jumps with Home and End', () => {
  const { slider, onValueChange } = renderSlider()
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(onValueChange).toHaveBeenLastCalledWith('high')
  fireEvent.keyDown(slider, { key: 'ArrowLeft' })
  expect(onValueChange).toHaveBeenLastCalledWith('low')
  fireEvent.keyDown(slider, { key: 'End' })
  expect(onValueChange).toHaveBeenLastCalledWith('max')
  fireEvent.keyDown(slider, { key: 'Home' })
  expect(onValueChange).toHaveBeenLastCalledWith('low')
})

it('picks the stop nearest a click, once, on release', () => {
  const { slider, onValueChange } = renderSlider()
  // 222px wide: stop centres sit 11px in from each end, 50px apart.
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  fireEvent.pointerDown(slider, { clientX: 158, button: 0, pointerId: 1 })
  expect(onValueChange).not.toHaveBeenCalled()
  fireEvent.pointerUp(slider, { clientX: 158, pointerId: 1 })
  expect(onValueChange).toHaveBeenCalledTimes(1)
  expect(onValueChange).toHaveBeenCalledWith('xhigh')
})

it('turns a mode off when its level is picked again while dimmed', () => {
  const { slider, onValueChange } = renderSlider({ dimmed: true })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  fireEvent.pointerDown(slider, { clientX: 61, button: 0, pointerId: 1 })
  fireEvent.pointerUp(slider, { clientX: 61, pointerId: 1 })
  expect(onValueChange).toHaveBeenCalledWith('medium')
})

it('is a disabled full-length track with no stops when the model has no levels', () => {
  const { slider, onValueChange } = renderSlider({ stops: [], value: undefined })
  expect(slider.getAttribute('aria-disabled')).toBe('true')
  expect(slider.hasAttribute('tabindex')).toBe(false)
  expect(slider.getAttribute('aria-valuetext')).toBe('No effort levels')
  expect(slider.querySelectorAll('[data-effort-stop]')).toHaveLength(0)
  expect(slider.className).toContain('flex-1')
  expect(screen.getByText('—')).toBeTruthy()
  fireEvent.keyDown(slider, { key: 'End' })
  fireEvent.pointerDown(slider, { clientX: 100, button: 0, pointerId: 1 })
  fireEvent.pointerUp(slider, { clientX: 100, pointerId: 1 })
  expect(onValueChange).not.toHaveBeenCalled()
})

it('paints only with theme tokens, so theme plugins recolor it', () => {
  const { slider } = renderSlider()
  const root = slider.parentElement!
  const elements = [root, ...root.querySelectorAll('*')]
  const colorUtility = /^(?:[^:\s]+:)*(?:bg|text|ring|outline|border|shadow)-([a-z-]+?)(?:\/\d+)?$/
  const tokens = new Set([
    'primary',
    'primary-foreground',
    'ring',
    'foreground',
    'muted-foreground'
  ])
  const nonColor =
    /^(?:none|sm|md|xs|lg|\d|offset|hidden|\[|x-|y-|t$|b$|l$|r$)|^(?:transparent|current)$/
  for (const element of elements) {
    const style = element.getAttribute('style') ?? ''
    expect(style).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl|oklch|color-mix/i)
    for (const cls of (element.getAttribute('class') ?? '').split(/\s+/)) {
      const color = colorUtility.exec(cls)?.[1]
      if (color && !nonColor.test(color)) {
        expect(tokens, `${cls} on ${element.tagName}`).toContain(color)
      }
    }
  }
})

const thumbOf = (slider: HTMLElement): HTMLElement =>
  slider.querySelector<HTMLElement>('[data-effort-thumb]')!.parentElement!
const fillOf = (slider: HTMLElement): HTMLElement =>
  slider.firstElementChild!.firstElementChild as HTMLElement
const litStops = (slider: HTMLElement): string[] =>
  [...slider.querySelectorAll('[data-effort-stop][data-on]')].map((stop) =>
    stop.getAttribute('data-effort-stop')!
  )

it('claims no level for a value outside the stops, and keeps Arguments out of them', () => {
  expect(
    effortSliderLevels(['arguments', 'low', 'high'].map(level)).stops.map((stop) => stop.value)
  ).toEqual(['low', 'high'])
  const { slider, onValueChange } = renderSlider({ value: undefined, unsetLabel: 'Unknown' })
  expect(slider.getAttribute('aria-valuetext')).toBe('Unknown')
  expect(screen.getByText('—')).toBeTruthy()
  // No thumb or fill sits on the first stop, which would read as that level chosen.
  expect(thumbOf(slider).className).toContain('invisible')
  expect(fillOf(slider).className).toContain('invisible')
  expect(slider.querySelectorAll('[data-effort-stop]')).toHaveLength(5)
  expect(litStops(slider)).toEqual([])
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(onValueChange).toHaveBeenLastCalledWith('low')
})

it('shows and announces the unset text for an unknown value, and steps from no stop to the first', () => {
  const { slider, onValueChange } = renderSlider({ value: undefined, unsetText: 'Default' })
  expect(slider.previousElementSibling!.textContent).toBe('Default')
  expect(slider.getAttribute('aria-valuetext')).toBe('Default')
  expect(thumbOf(slider).className).toContain('invisible')
  expect(fillOf(slider).className).toContain('invisible')
  expect(litStops(slider)).toEqual([])
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(onValueChange).toHaveBeenLastCalledWith('low')
})

const TRACK_FOCUS_RING = [
  'outline-ring/50',
  'outline-offset-1',
  'group-focus-visible/effort:outline-3',
  'group-focus-visible/effort:ring-1',
  'group-focus-visible/effort:ring-primary/65'
]
const trackOf = (slider: HTMLElement): HTMLElement => slider.firstElementChild as HTMLElement

it('moves the focus ring to the track while no thumb shows, and keeps it on the thumb otherwise', () => {
  for (const props of [
    { value: undefined, unsetText: 'Default' },
    { value: 'arguments', unsetLabel: 'Set by Arguments' }
  ]) {
    const { slider } = renderSlider(props)
    expect(thumbOf(slider).className).toContain('invisible')
    for (const cls of TRACK_FOCUS_RING) {
      expect(trackOf(slider).classList.contains(cls), cls).toBe(true)
    }
    cleanup()
  }
  const { slider } = renderSlider({ value: 'high' })
  for (const cls of TRACK_FOCUS_RING) {
    expect(trackOf(slider).classList.contains(cls), cls).toBe(false)
  }
  expect(
    slider
      .querySelector('[data-effort-thumb]')!
      .classList.contains('group-focus-visible/effort:outline-3')
  ).toBe(true)
})

it('places the thumb and fill on a known level', () => {
  const { slider } = renderSlider({ value: 'high', unsetText: 'Default' })
  expect(slider.previousElementSibling!.textContent).toBe('high')
  expect(slider.getAttribute('aria-valuetext')).toBe('high')
  expect(thumbOf(slider).className).not.toContain('invisible')
  expect(fillOf(slider).className).not.toContain('invisible')
  expect(thumbOf(slider).style.transform).toBe('translateX(50%)')
  expect(litStops(slider)).toEqual(['low', 'medium', 'high'])
})

it('shows the thumb while a click on an unknown value is held and applied', () => {
  const onValueChange = vi.fn()
  const props = {
    stops: STOPS,
    value: undefined,
    onValueChange,
    ariaLabel: 'Effort',
    labelSizers: [],
    unsetText: 'Default'
  }
  const { rerender } = render(<NativeChatEffortSlider {...props} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  fireEvent.pointerDown(slider, { clientX: 111, button: 0, pointerId: 1 })
  expect(thumbOf(slider).className).not.toContain('invisible')
  fireEvent.pointerUp(slider, { clientX: 111, pointerId: 1 })
  expect(onValueChange).toHaveBeenLastCalledWith('high')
  // The picked level holds while it is applied, so the thumb does not vanish mid-write.
  rerender(<NativeChatEffortSlider {...props} busy />)
  expect(thumbOf(slider).className).not.toContain('invisible')
  expect(slider.getAttribute('aria-valuetext')).toBe('high')
})

it('ignores steps while the previous level is still being applied', () => {
  const { slider, onValueChange } = renderSlider({ busy: true })
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  fireEvent.keyDown(slider, { key: 'End' })
  expect(onValueChange).not.toHaveBeenCalled()
})

it('lets only the pointer that started a drag end it', () => {
  const { slider, onValueChange } = renderSlider()
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  fireEvent.pointerDown(slider, { clientX: 11, button: 0, pointerId: 1 })
  fireEvent.pointerDown(slider, { clientX: 211, button: 0, pointerId: 2 })
  fireEvent.pointerUp(slider, { clientX: 211, pointerId: 2 })
  expect(onValueChange).not.toHaveBeenCalled()
  fireEvent.pointerCancel(slider, { pointerId: 1 })
  fireEvent.pointerUp(slider, { clientX: 11, pointerId: 1 })
  expect(onValueChange).not.toHaveBeenCalled()
})

it('drops a drag released while a keyed level is still being applied', () => {
  const onValueChange = vi.fn()
  const props = {
    stops: STOPS,
    value: 'medium',
    onValueChange,
    ariaLabel: 'Effort',
    labelSizers: []
  }
  const { rerender } = render(<NativeChatEffortSlider {...props} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  fireEvent.pointerDown(slider, { clientX: 111, button: 0, pointerId: 1 })
  rerender(<NativeChatEffortSlider {...props} busy />)
  fireEvent.pointerUp(slider, { clientX: 111, pointerId: 1 })
  expect(onValueChange).not.toHaveBeenCalled()
})

it('keeps an enabled slider’s position numeric when its value is unknown', () => {
  const { slider } = renderSlider({ value: 'unknown', unsetText: 'Default' })
  expect(slider.getAttribute('aria-valuenow')).toBe('0')
  expect(slider.getAttribute('aria-valuetext')).toBe('Default')
  expect(thumbOf(slider).className).toContain('invisible')
})

it('announces a level by its full name while showing the compact one', () => {
  const { slider } = renderSlider({
    stops: [{ value: 'xhigh', label: 'XHigh', name: 'Extra high' }],
    value: 'xhigh'
  })
  expect(slider.getAttribute('aria-valuetext')).toBe('Extra high')
  expect(screen.getByText('XHigh')).toBeTruthy()
})

it('commits the level a held drag showed, and nothing once the slider is disabled', () => {
  const onValueChange = vi.fn()
  const props = {
    stops: STOPS,
    value: 'medium',
    onValueChange,
    ariaLabel: 'Effort',
    labelSizers: []
  }
  const { rerender } = render(<NativeChatEffortSlider {...props} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  // Press on High (index 2); the list then loses `low`, so index 2 would now be Extra high.
  fireEvent.pointerDown(slider, { clientX: 111, button: 0, pointerId: 1 })
  rerender(<NativeChatEffortSlider {...props} stops={STOPS.slice(1)} />)
  // The preview shows the same level the release will write, inside the new range.
  expect(slider.getAttribute('aria-valuetext')).toBe('high')
  expect(slider.getAttribute('aria-valuenow')).toBe('1')
  expect(slider.getAttribute('aria-valuemax')).toBe('3')
  fireEvent.pointerUp(slider, { clientX: 111, pointerId: 1 })
  expect(onValueChange).toHaveBeenLastCalledWith('high')
  onValueChange.mockClear()
  rerender(<NativeChatEffortSlider {...props} />)
  fireEvent.pointerDown(slider, { clientX: 11, button: 0, pointerId: 2 })
  rerender(<NativeChatEffortSlider {...props} disabled />)
  fireEvent.pointerUp(slider, { clientX: 11, pointerId: 2 })
  expect(onValueChange).not.toHaveBeenCalled()
})

it('snaps a moved drag’s thumb to the held stop when the stops change', () => {
  const onValueChange = vi.fn()
  const props = {
    stops: STOPS,
    value: 'medium',
    onValueChange,
    ariaLabel: 'Effort',
    labelSizers: []
  }
  const { rerender } = render(<NativeChatEffortSlider {...props} />)
  const slider = screen.getByRole('slider', { name: 'Effort' })
  vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 222, 28))
  // Drag to 59% of the track (High), then `low` goes away: High is now stop 1 of 0..3.
  fireEvent.pointerDown(slider, { clientX: 11, button: 0, pointerId: 1 })
  fireEvent.pointerMove(slider, { clientX: 129, pointerId: 1 })
  expect(slider.getAttribute('aria-valuetext')).toBe('high')
  rerender(<NativeChatEffortSlider {...props} stops={STOPS.slice(1)} />)
  const thumb = slider.querySelector('[data-effort-thumb]')!.parentElement!
  expect(thumb.style.transform).toBe(`translateX(${(1 / 3) * 100}%)`)
  fireEvent.pointerUp(slider, { clientX: 129, pointerId: 1 })
  expect(onValueChange).toHaveBeenLastCalledWith('high')
})
