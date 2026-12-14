import { withoutByteOrderMark } from '../../../../src/shared/text/byte-order-mark'

// The same `---` (YAML) and `+++` (TOML) blocks the desktop preview reads as front matter.
const FRONT_MATTER = /^(---|\+\+\+)[ \t]*\r?\n([\s\S]*?\r?\n)??\1[ \t]*(?:\r?\n|$)/

/** Front matter as a code block: read as Markdown, its closing `---` turns the fields into a heading. */
export function withFrontMatterAsCode(content: string): string {
  const text = withoutByteOrderMark(content)
  const match = FRONT_MATTER.exec(text)
  if (!match) {
    return content
  }
  const [block, fence, fields = ''] = match
  const body = text.slice(block.length)
  return fields.trim() ? `~~~~${fence === '---' ? 'yaml' : 'toml'}\n${fields}~~~~\n\n${body}` : body
}
