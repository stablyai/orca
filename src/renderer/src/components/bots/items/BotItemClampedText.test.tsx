// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { BotItemClampedText } from './comments/BotItemClampedText'
import type { BotItemVisualSource } from './BotItemInlineVisual'

afterEach(cleanup)

const VISUAL_SOURCE: BotItemVisualSource = {
  target: { kind: 'local' },
  worktreeId: 'wt-1',
  sessionId: 'chat-1',
  files: []
}

describe('BotItemClampedText inline visual boundary', () => {
  it('mounts no iframe while collapsed and stays expandable even for a single-line directive', () => {
    const { container } = render(
      <BotItemClampedText
        text='::orca-visual{file="latency.html" title="P99 Latency"}'
        clampClassName="max-h-[57px]"
        variant="underlined"
        visualSource={VISUAL_SOURCE}
      />
    )

    expect(container.querySelector('iframe')).toBeNull()
    expect(screen.getByRole('button', { name: 'P99 Latency' })).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Show more' })).not.toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'P99 Latency' }))
    expect(screen.getByRole('button', { name: 'Show less' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'P99 Latency' })).toBeNull()
  })

  it('leaves directives inert when no visualSource is provided (e.g. owner comments)', () => {
    const { container } = render(
      <BotItemClampedText
        text='::orca-visual{file="latency.html" title="P99 Latency"}'
        clampClassName="max-h-[57px]"
        variant="underlined"
      />
    )

    expect(container.querySelector('iframe')).toBeNull()
    expect(container.querySelector('[data-bot-item-visual-placeholder]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })
})
