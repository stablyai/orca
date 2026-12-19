// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatEffortControl } from './NativeChatEffortControl'

afterEach(cleanup)

const LEVELS = ['low', 'medium', 'high'].map((value) => ({ value, label: value }))

// A running chat at rest that never reported its effort: levels known, value unset.
const unreported = (over: Partial<SessionOptionDescriptor> = {}): SessionOptionDescriptor => ({
  id: 'effort',
  label: 'Effort',
  category: 'thought_level',
  transport: 'agent-session',
  settable: true,
  valueSource: 'unknown',
  kind: { type: 'select', choices: LEVELS },
  ...over
})

function renderControl(descriptor: SessionOptionDescriptor, gone = false) {
  const onSet = vi.fn()
  render(
    <NativeChatEffortControl
      descriptor={descriptor}
      gone={gone}
      busy={false}
      reason={null}
      part="slider"
      onSet={onSet}
    />
  )
  const slider = screen.getByRole('slider')
  return {
    onSet,
    slider,
    shown: slider.previousElementSibling!.lastElementChild!.textContent,
    thumbHidden: slider
      .querySelector('[data-effort-thumb]')!
      .parentElement!.className.includes('invisible'),
    fillHidden: slider.firstElementChild!.firstElementChild!.className.includes('invisible')
  }
}

it('shows an unreported effort as the agent default, with no level claimed', () => {
  const { slider, shown, thumbHidden, fillHidden, onSet } = renderControl(unreported())
  expect(shown).toBe('Default')
  expect(slider.getAttribute('aria-valuetext')).toBe('Default')
  expect(thumbHidden).toBe(true)
  expect(fillHidden).toBe(true)
  expect(slider.querySelectorAll('[data-effort-stop]')).toHaveLength(3)
  expect(slider.querySelectorAll('[data-effort-stop][data-on]')).toHaveLength(0)
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  expect(onSet).toHaveBeenLastCalledWith('low')
})

it('places a known level as before', () => {
  const descriptor = unreported({
    valueSource: 'reported',
    kind: { type: 'select', choices: LEVELS, currentValue: 'medium' }
  })
  const { slider, shown, thumbHidden, fillHidden } = renderControl(descriptor)
  expect(shown).toBe('Med')
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')
  expect(thumbHidden).toBe(false)
  expect(fillHidden).toBe(false)
})

it('does not claim the agent default while levels load or once the option is gone', () => {
  const loading = renderControl(unreported({ settable: false, disabledReason: 'models-loading' }))
  expect(loading.shown).toBe('—')
  expect(loading.slider.getAttribute('aria-valuetext')).toBe('Not set')
  cleanup()
  const gone = renderControl(unreported(), true)
  expect(gone.shown).toBe('—')
  expect(gone.slider.getAttribute('aria-valuetext')).toBe('No effort levels')
  expect(gone.slider.querySelectorAll('[data-effort-stop]')).toHaveLength(0)
  cleanup()
  // No levels at all: the disabled empty track, never a Default.
  const empty = renderControl(unreported({ kind: { type: 'select', choices: [] } }))
  expect(empty.shown).toBe('—')
  expect(empty.slider.getAttribute('aria-valuetext')).toBe('No effort levels')
})

it('still names an effort set by Arguments, without placing it on a level', () => {
  const descriptor = unreported({
    valueSource: 'applied',
    kind: {
      type: 'select',
      choices: [...LEVELS, { value: 'arguments', label: 'Set by Arguments' }],
      currentValue: 'arguments'
    }
  })
  const { slider, shown, thumbHidden } = renderControl(descriptor)
  expect(shown).toBe('—')
  expect(slider.getAttribute('aria-valuetext')).toBe('Set by Arguments')
  expect(thumbHidden).toBe(true)
})

it('widens the label column for a level longer than the known names, and only for that model', () => {
  const sizers = (choices: { value: string; label: string }[]): string[] => {
    const { slider } = renderControl(unreported({ kind: { type: 'select', choices } }))
    const column = slider.previousElementSibling!
    const names = [...column.querySelectorAll('.invisible')].map((span) => span.textContent!)
    cleanup()
    return names
  }
  const baseline = sizers([])
  expect(sizers(LEVELS)).toEqual(baseline)
  const persistent = [...LEVELS, { value: 'persistent', label: 'persistent' }]
  const withPersistent = sizers(persistent)
  expect(baseline).not.toContain('Persistent')
  expect(withPersistent).toEqual([...baseline, 'Persistent'])
})
