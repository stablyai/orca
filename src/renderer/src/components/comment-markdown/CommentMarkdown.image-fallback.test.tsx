// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import CommentMarkdown from './CommentMarkdown'

afterEach(cleanup)

const privateImage = 'https://github.com/acme/app/blob/feature/docs/preview.png?raw=true'
const content = `| a |\n| - |\n| ![Preview](${privateImage}) |\n\n![Preview](${privateImage})`

describe('document markdown image fallback', () => {
  it.each([false, true])(
    'swaps an image that fails to load for a link (onLinkClick: %s)',
    (handler) => {
      const view = render(
        <CommentMarkdown
          variant="document"
          content={content}
          onLinkClick={handler ? () => {} : undefined}
        />
      )
      view.container.querySelectorAll('img').forEach((img) => fireEvent.error(img))

      expect(view.container.querySelector('img')).toBeNull()
      const links = Array.from(view.container.querySelectorAll('a'), (a) => [
        a.textContent,
        a.getAttribute('href')
      ])
      expect(links).toEqual([
        ['Preview', privateImage],
        ['Preview', privateImage]
      ])
    }
  )

  it('keeps the plain image when a non-web image fails to load', () => {
    const view = render(<CommentMarkdown variant="document" content="![B](/uploads/abc/b.png)" />)
    const img = view.getByAltText('B')
    fireEvent.error(img)

    expect(img.isConnected).toBe(true)
    expect(view.container.querySelector('a')).toBeNull()
  })

  it('keeps the lightbox for an image that loads', () => {
    const view = render(<CommentMarkdown variant="document" content={`![A](${privateImage})`} />)
    const img = view.getByAltText('A')
    fireEvent.load(img)

    expect(img.isConnected).toBe(true)
    expect(img.closest('button')).not.toBeNull()
  })

  it('routes failed HTTP(S) image fallback click and aux-click through onLinkClick', () => {
    const onLinkClick = vi.fn()
    const view = render(
      <CommentMarkdown
        variant="document"
        content={`![Preview](${privateImage})`}
        onLinkClick={onLinkClick}
      />
    )
    fireEvent.error(view.getByAltText('Preview'))

    const link = view.getByRole('link', { name: 'Preview' })
    fireEvent.click(link)
    fireEvent(link, new MouseEvent('auxclick', { bubbles: true, button: 1 }))

    expect(onLinkClick).toHaveBeenCalledTimes(2)
    expect(onLinkClick.mock.calls[0]?.[1]).toBe(privateImage)
    expect(onLinkClick.mock.calls[1]?.[1]).toBe(privateImage)
  })

  it('renders a non-anchor fallback without nesting <a> when a linked image fails', () => {
    const onLinkClick = vi.fn()
    const targetUrl = 'https://example.com/details'
    const view = render(
      <CommentMarkdown
        variant="document"
        content={`[![Preview](${privateImage})](${targetUrl})`}
        onLinkClick={onLinkClick}
      />
    )
    fireEvent.error(view.getByAltText('Preview'))

    const anchors = view.container.querySelectorAll('a')
    expect(anchors).toHaveLength(1)
    expect(anchors[0]?.getAttribute('href')).toBe(targetUrl)
    expect(anchors[0]?.querySelector('a')).toBeNull()
    expect(anchors[0]?.textContent).toBe('Preview')

    fireEvent.click(anchors[0]!.firstElementChild!)
    expect(onLinkClick).toHaveBeenCalledTimes(1)
    expect(onLinkClick.mock.calls[0]?.[1]).toBe(targetUrl)
  })
})
