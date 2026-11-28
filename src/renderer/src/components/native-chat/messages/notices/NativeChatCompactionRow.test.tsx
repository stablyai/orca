// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeChatWorkingStatus } from '../../conversation/turns/NativeChatWorkingStatus'
import { NativeChatNoticeRow } from './NativeChatNoticeRow'

afterEach(cleanup)

describe('the compaction notice', () => {
  it('is a centered separator named by its label, with short rules instead of a line across', () => {
    render(
      <NativeChatNoticeRow
        block={{ type: 'text', text: 'Context compacted', presentation: 'compaction' }}
      />
    )
    const separator = screen.getByRole('separator', { name: 'Context compacted' })
    expect(separator).toHaveTextContent('Context compacted')
    expect(separator).toHaveClass('justify-center')
    // Two 28px fading rules; nothing stretches across the transcript.
    expect(separator.querySelectorAll('.w-7')).toHaveLength(2)
    expect(separator.querySelector('.flex-1')).toBeNull()
    expect(separator.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('leaves a cleared context on the full-width divider', () => {
    render(
      <NativeChatNoticeRow
        block={{ type: 'text', text: 'Context cleared', presentation: 'context-cleared' }}
      />
    )
    const separator = screen.getByRole('separator', { name: 'Context cleared' })
    expect(separator.querySelectorAll('.flex-1')).toHaveLength(2)
  })
})

describe('the turn bar over a compaction', () => {
  const bar = (compactionBelow?: boolean) =>
    render(
      <NativeChatWorkingStatus startedAt={1} workedSeconds={7} compactionBelow={compactionBelow} />
    ).container.firstElementChild

  it('keeps its rule and full gap by default', () => {
    expect(bar()).toHaveClass('border-b')
    expect(bar()).not.toHaveClass('-mb-2')
  })

  it('leaves out its rule and draws the compaction row close when one sits right below', () => {
    expect(bar(true)).not.toHaveClass('border-b')
    expect(bar(true)).toHaveClass('-mb-2')
  })
})
