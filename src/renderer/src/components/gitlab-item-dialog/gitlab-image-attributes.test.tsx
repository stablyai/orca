import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitLabEmojiMarkdown } from './gitlab-emoji-shortcodes'

function shownText(content: string): string {
  const html = renderToStaticMarkup(
    <CommentMarkdown content={content} extension={gitLabEmojiMarkdown} variant="document" />
  )
  return html
    .replace(/<img [^>]*>/g, '[img]')
    .replace(/<[^>]+>/g, '')
    .trim()
}

const IMAGE = '![shot](https://example.com/shot.png)'

it.each([
  [`Before\n\n${IMAGE}{width=900 height=257}\n\nAfter`, /^Before\s*\[img\]\s*After$/],
  [`${IMAGE}{width="522" height="312"} caption`, /^\[img\] caption$/],
  [`${IMAGE}{width=75%}${IMAGE}{.float-right width=100px}`, /^\[img\]\[img\]$/],
  [`| a |\n| - |\n| [${IMAGE}{width=12}](https://example.com) ok |`, /^a\s*\[img\] ok$/]
])('hides the size GitLab stores after an image: %s', (content, shown) => {
  expect(shownText(content)).toMatch(shown)
})

it('keeps braces GitLab shows as text', () => {
  expect(shownText(`${IMAGE}{width=100 foo}`)).toBe('[img]{width=100 foo}')
  expect(shownText(`${IMAGE} {width=100}`)).toBe('[img] {width=100}')
  expect(shownText('run {width=100}')).toBe('run {width=100}')
})
