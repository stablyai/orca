// @vitest-environment happy-dom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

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
})
