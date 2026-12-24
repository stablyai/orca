import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { gitHubEmojiMarkdown } from './github-emoji-shortcodes'

function text(markdown: string): string {
  return renderToStaticMarkup(
    <CommentMarkdown content={markdown} variant="document" extension={gitHubEmojiMarkdown} />
  )
    .replace(/<[^>]+>/g, '')
    .replaceAll('&quot;', '"')
    .trim()
}

// Every expected value is what GitHub's own Markdown API returns for the same text.
it('draws the emoji GitHub draws, in Markdown and raw HTML', () => {
  expect(text('All lines are covered by tests :white_check_mark:')).toBe(
    'All lines are covered by tests ✅'
  )
  expect(text('Note: a:b :+1: :warning: :hugs:')).toBe('Note: a:b 👍 ⚠️ 🤗')
  expect(text('| :x: |\n|---|\n| :bug: |')).toMatch(/^❌\s*🐛$/)
  expect(text('<details><summary>:rocket: Notes</summary>\n\nx\n</details>')).toMatch(/^🚀 Notes/)
})

it('leaves code, unknown names and image-only names as typed', () => {
  expect(text(':tada: `:tada:` <code>:tada:</code>')).toBe('🎉 :tada: :tada:')
  expect(text('```\n:tada:\n```')).toBe(':tada:')
  expect(text(':wave_tone3: :octocat: :TADA: :x:')).toBe(':wave_tone3: :octocat: :TADA: ❌')
})

it('draws a run of text only when its first :word: starts the run or follows a space', () => {
  for (const typed of [
    '10:30:45 :tada:',
    '(:tada:)',
    'std::x::y',
    '中:tada:',
    'a:zzz:b :tada:',
    'x\t:tada:'
  ]) {
    expect(text(typed)).toBe(typed)
  }
  expect(text(':tada: 1:x:2 (:x:)')).toBe('🎉 1❌2 (❌)')
  expect(text('(:x:)\n:tada:')).toMatch(/^\(:x:\)\s*🎉$/)
})

it('lets a colon close one emoji or open the next, not both', () => {
  expect(text(':x::x: :notreal:tada: :a:b:')).toBe('❌❌ :notreal🎉 🅰️b:')
})
