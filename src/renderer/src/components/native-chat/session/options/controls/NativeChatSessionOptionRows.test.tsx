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

// What each footer must show in its chip slot, in order, after the track.
const CHIPS = ['Ultracode|fastMode', 'serviceTier', '']

it('puts effort, Ultracode and speed on one row whose track and label column match for every agent', () => {
  for (const layout of ['inline', 'menu'] as const) {
    SHAPES.forEach((options, shape) => {
      const { container } = render(
        <NativeChatSessionOptionRows
          options={options}
          shownReason={null}
          pendingIds={new Set()}
          divided={false}
          layout={layout}
          onSet={() => {}}
          onAction={() => {}}
        />
      )
      const slider = screen.queryByRole('slider')
      // The in-chat picker draws nothing for a model without options.
      expect(slider === null).toBe(layout === 'menu' && options.length === 0)
      if (slider) {
        const placeholder = [...container.querySelectorAll('.invisible')].find(
          (node) => node.textContent === 'Fast'
        )!
        const chips = placeholder.parentElement!.parentElement!
        const row = chips.parentElement!
        // The track is the slot's only neighbour, so its length depends on nothing the agent offers.
        expect(row.children).toHaveLength(2)
        expect(chips.previousElementSibling!.contains(slider)).toBe(true)
        expect(chips.firstElementChild!.textContent).toBe('FastUltracode')
        const shown = [...chips.lastElementChild!.children].map(
          (chip) =>
            chip.querySelector('[data-option-id]')?.getAttribute('data-option-id') ??
            chip.textContent
        )
        expect(shown.join('|')).toBe(CHIPS[shape])
        // Nothing sits on a row of its own: every option is inside this one.
        for (const node of container.querySelectorAll('[data-option-id]')) {
          expect(row.contains(node)).toBe(true)
        }
        const label = slider.previousElementSibling!
        expect(
          [...label.querySelectorAll(':scope > .invisible')]
            .map((node) => node.textContent)
            .join('|')
        ).toBe('Default|None|Off|Min|Low|Med|High|XHigh|Max|Ultra|—')
      }
      cleanup()
    })
  }
})

it("shows no chosen effort on a launch draft's Default stop, and an unreported live one as the agent default", () => {
  const levels = (choices: string[]): SessionOptionDescriptor => {
    const descriptor = effort(choices)
    return descriptor.kind.type === 'select'
      ? {
          ...descriptor,
          valueSource: 'unknown',
          kind: { ...descriptor.kind, currentValue: undefined }
        }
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
    expect(slider.getAttribute('aria-valuetext')).toBe(expected ?? 'Default')
    cleanup()
  }
})

it('right-aligns footer toggle chips inside the fixed-width chip slot across layouts', () => {
  const singleChipShapes: SessionOptionDescriptor[][] = [
    [effort(['low', 'medium', 'high']), FAST],
    [effort(['low', 'medium', 'high', 'ultracode'])],
    [effort(['low', 'medium', 'high']), TIERS]
  ]
  for (const layout of ['inline', 'menu', 'settings'] as const) {
    for (const options of singleChipShapes) {
      const { container } = render(
        <NativeChatSessionOptionRows
          options={options}
          shownReason={null}
          pendingIds={new Set()}
          divided={false}
          layout={layout}
          onSet={() => {}}
          onAction={() => {}}
        />
      )
      const placeholder = [...container.querySelectorAll('.invisible')].find(
        (node) => node.textContent === 'Fast'
      )!
      const chips = placeholder.parentElement!.parentElement!
      const visibleChips = chips.lastElementChild!
      expect(visibleChips.className.split(/\s+/)).toContain('justify-end')
      cleanup()
    }
  }
})
