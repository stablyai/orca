// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatSessionOptionRows } from './NativeChatSessionOptionRows'

afterEach(cleanup)

const base = { transport: 'agent-session', settable: true, valueSource: 'applied' } as const
const effort = (choices: string[]): SessionOptionDescriptor => ({
  ...base,
  id: 'effort',
  label: 'Effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    currentValue: choices[0],
    choices: choices.map((value) => ({ value, label: value }))
  }
})
const FAST: SessionOptionDescriptor = {
  ...base,
  id: 'fastMode',
  label: 'Fast mode',
  kind: { type: 'boolean', currentValue: false }
}
const TIERS: SessionOptionDescriptor = {
  ...base,
  id: 'serviceTier',
  label: 'Speed',
  kind: {
    type: 'select',
    currentValue: 'default',
    choices: [
      { value: 'default', label: 'Standard' },
      { value: 'priority', label: 'Fast' },
      { value: 'flex', label: 'Flex' }
    ]
  }
}

// Each footer shape an agent can produce: levels with Ultracode and Fast, a speed list, and nothing.
const SHAPES: SessionOptionDescriptor[][] = [
  [effort(['low', 'medium', 'high', 'xhigh', 'max', 'ultracode']), FAST],
  [effort(['low', 'medium', 'high']), TIERS],
  []
]

it('reserves the same Fast and Ultracode width beside the track in every footer', () => {
  for (const options of SHAPES) {
    const { container } = render(
      <NativeChatSessionOptionRows
        options={options}
        shownReason={null}
        pendingIds={new Set()}
        divided={false}
        layout="inline"
        onSet={() => {}}
        onAction={() => {}}
      />
    )
    const chips = container.querySelector<HTMLElement>('.grid.shrink-0')!
    // The track is the region's only neighbour, so its length depends on nothing the agent offers.
    expect(chips.parentElement!.children).toHaveLength(2)
    expect(chips.previousElementSibling!.contains(screen.getByRole('slider'))).toBe(true)
    const sizer = chips.firstElementChild!
    expect(sizer.textContent).toBe('FastUltracode')
    expect([...sizer.children].every((child) => child.classList.contains('invisible'))).toBe(true)
    cleanup()
  }
})

it("shows no chosen effort on a launch draft's Default stop, and an unreported live one as unset", () => {
  const levels = (choices: string[]): SessionOptionDescriptor => {
    const descriptor = effort(choices)
    return descriptor.kind.type === 'select'
      ? { ...descriptor, kind: { ...descriptor.kind, currentValue: undefined } }
      : descriptor
  }
  for (const [options, expected] of [
    [[levels(['__text_action_default__', 'low', 'high'])], '__text_action_default__'],
    [[levels(['low', 'high'])], undefined],
    // A live session's own `default` is a real level: an unreported effort is not assumed to be it.
    [[levels(['default', 'low', 'high'])], undefined]
  ] as const) {
    render(
      <NativeChatSessionOptionRows
        options={options}
        shownReason={null}
        pendingIds={new Set()}
        divided={false}
        layout="inline"
        onSet={() => {}}
        onAction={() => {}}
      />
    )
    const slider = screen.getByRole('slider')
    expect(slider.getAttribute('aria-valuetext')).toBe(expected ?? 'Not set')
    cleanup()
  }
})
