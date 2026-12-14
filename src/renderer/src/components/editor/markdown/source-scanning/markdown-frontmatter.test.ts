import { expect, it } from 'vitest'
import {
  extractFrontMatter,
  frontMatterRichEditing,
  markdownFrontMatterInner
} from './markdown-frontmatter'

it('keeps a UTF-8 BOM and CRLF front matter intact when the document body is edited', () => {
  const raw = '\uFEFF---\r\ntitle: Report\r\n---\r\n'
  const frontMatter = extractFrontMatter(`${raw}# Draft\r\n`)

  expect(frontMatter).toEqual({ raw, body: '# Draft\r\n' })
  expect(markdownFrontMatterInner(frontMatter)).toBe('title: Report')
  expect(frontMatterRichEditing(frontMatter!).join('# Final\n')).toBe(`${raw}# Final\r\n`)
})

it('writes lines added in the rich editor with the CRLF of the front matter', () => {
  const raw = '---\r\ntitle: Notes\r\n---\r\n'
  // The rich editor serializes in LF when the body gives it no line ending to follow.
  const edited = '# Notes\n\nSecond line'
  const oneLine = frontMatterRichEditing(extractFrontMatter(`${raw}# Notes`)!)
  expect(oneLine.join(edited)).toBe(`${raw}# Notes\r\n\r\nSecond line`)
  // The saved body comes back to the editor as the text it wrote, so no reload follows.
  expect(frontMatterRichEditing(extractFrontMatter(oneLine.join(edited))!).body).toBe(edited)

  const noNewline = frontMatterRichEditing(extractFrontMatter('---\r\ntitle: Notes\r\n---')!)
  expect(noNewline.join(edited)).toBe(`${raw}# Notes\r\n\r\nSecond line`)
})

it('keeps the CRLF decision for a mostly CRLF body after an edit, so the editor does not reload', () => {
  const raw = '---\r\ntitle: Notes\r\n---\r\n'
  const mixed = frontMatterRichEditing(extractFrontMatter(`${raw}# Notes\r\n\r\nFirst\n`)!)
  expect(mixed.body).toBe('# Notes\n\nFirst\n')
  const edited = '# Notes\n\nFirst\n\nSecond\n'
  expect(mixed.join(edited)).toBe(`${raw}# Notes\r\n\r\nFirst\r\n\r\nSecond\r\n`)
  expect(frontMatterRichEditing(extractFrontMatter(mixed.join(edited))!).body).toBe(edited)
})

it('saves an unedited mostly CRLF body with its original bytes', () => {
  const original = '---\r\ntitle: Notes\r\n---\r\n# Notes\r\n\r\nFirst\nSecond\r\n'
  const editing = frontMatterRichEditing(extractFrontMatter(original)!)
  expect(editing.join(editing.body)).toBe(original)
})

it('saves an unedited front-matter-only file without adding a newline at EOF', () => {
  for (const original of ['---\ntitle: X\n---', '+++\r\ntitle = "X"\r\n+++']) {
    const editing = frontMatterRichEditing(extractFrontMatter(original)!)
    expect(editing.join(editing.body)).toBe(original)
  }
  const lf = frontMatterRichEditing(extractFrontMatter('---\ntitle: X\n---')!)
  expect(lf.join('Text')).toBe('---\ntitle: X\n---\nText')
})

it('reads a fence line with trailing spaces or tabs as front matter, as the Markdown parser does', () => {
  for (const [raw, inner] of [
    ['--- \ntitle: Draft\n---\n', 'title: Draft'],
    ['---\ntitle: Draft\n---\t\n', 'title: Draft'],
    ['+++ \ntitle = "Draft"\n+++\n', 'title = "Draft"']
  ]) {
    const frontMatter = extractFrontMatter(`${raw}# Body\n`)
    expect(frontMatter).toEqual({ raw, body: '# Body\n' })
    expect(markdownFrontMatterInner(frontMatter)).toBe(inner)
  }
})

it.each(['---\n---\n', '+++ \r\n+++\t\r\n'])('returns no content for adjacent fences %j', (raw) => {
  const frontMatter = extractFrontMatter(`${raw}# Body\n`)
  expect(frontMatter).toEqual({ raw, body: '# Body\n' })
  expect(markdownFrontMatterInner(frontMatter)).toBe('')
})

it('closes an empty front matter block at its first fence, not at a later thematic break', () => {
  expect(extractFrontMatter('---\n---\nVisible paragraph\n\n---\n\nLast paragraph\n')).toEqual({
    raw: '---\n---\n',
    body: 'Visible paragraph\n\n---\n\nLast paragraph\n'
  })
})
