// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { ComposerAgentCopyChoice } from './ComposerAgentCopyChoice'

const initialState = useAppStore.getState()

afterEach(() => {
  cleanup()
  useAppStore.setState(initialState, true)
})

describe('ComposerAgentCopyChoice', () => {
  it('keeps the choice after the picked copy, the last one, is deleted, so the agent can be picked', () => {
    // No copies are left, but the pick still names the deleted one.
    useAppStore.setState({ settings: { ...initialState.settings!, agentCopies: [] } })
    const onChange = vi.fn()
    render(<ComposerAgentCopyChoice agent="claude" value="claude.gone" onChange={onChange} />)

    fireEvent.click(screen.getByText('Claude'))

    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('shows nothing for an agent without copies and no pick', () => {
    useAppStore.setState({ settings: { ...initialState.settings!, agentCopies: [] } })
    const { container } = render(
      <ComposerAgentCopyChoice agent="claude" value={null} onChange={vi.fn()} />
    )

    expect(container.childElementCount).toBe(0)
  })
})
