// @vitest-environment happy-dom
import { createElement } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NativeChatImageAttachmentPreview } from './NativeChatImageAttachmentPreview'

vi.mock('../../media/notes/NativeChatMediaViewer', () => ({
  NativeChatMediaViewer: () => null
}))
vi.mock('@/components/editor/document-images/useLocalImageSrc', () => ({
  useLocalImageSrc: () => undefined,
  loadLocalImageSrc: vi.fn()
}))

describe('NativeChatImageAttachmentPreview pending no-preview tile', () => {
  it('renders only the centered pending disc with no inline filename while keeping aria-label and title on unnumbered tiles', () => {
    render(
      createElement(NativeChatImageAttachmentPreview, {
        attachment: {
          id: 'pending-unnumbered',
          path: '',
          pending: true,
          pendingName: 'report.pdf'
        }
      })
    )

    const button = screen.getByRole('button', { name: 'Uploading report.pdf…' })
    expect(button.getAttribute('title')).toBe('report.pdf')
    expect(button.textContent).toBe('')
    expect(button.children).toHaveLength(1)

    const disc = button.firstElementChild
    expect(disc).not.toBeNull()
    expect(disc?.getAttribute('aria-hidden')).toBe('true')
    expect(disc?.getAttribute('class')).toContain('size-[26px]')
    expect(disc?.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 26 26')
  })
})
