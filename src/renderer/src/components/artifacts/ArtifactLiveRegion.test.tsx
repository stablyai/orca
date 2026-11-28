// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ArtifactLiveRegion } from './ArtifactLiveRegion'

afterEach(() => cleanup())

describe('ArtifactLiveRegion', () => {
  it('changes its text for every repeated message, measured against the last committed text', () => {
    const { container, rerender } = render(<ArtifactLiveRegion message="2 selected" seq={1} />)
    const region = container.querySelector('[aria-live="polite"]')
    expect(region?.textContent).toBe('2 selected')

    rerender(<ArtifactLiveRegion message="2 selected" seq={2} />)
    expect(region?.textContent).toBe('2 selected ')
    // Two updates landing in one commit (seq moves by 2): a parity nonce would repeat the old text here.
    rerender(<ArtifactLiveRegion message="2 selected" seq={4} />)
    expect(region?.textContent).toBe('2 selected')
  })

  it('reads a new message as is and empties silently', () => {
    const { container, rerender } = render(<ArtifactLiveRegion message="1 selected" seq={1} />)
    const region = container.querySelector('[aria-live="polite"]')
    rerender(<ArtifactLiveRegion message="3 selected" seq={2} />)
    expect(region?.textContent).toBe('3 selected')
    rerender(<ArtifactLiveRegion message="" seq={2} />)
    expect(region?.textContent).toBe('')
    rerender(<ArtifactLiveRegion message="3 selected" seq={3} />)
    expect(region?.textContent).toBe('3 selected')
  })
})
