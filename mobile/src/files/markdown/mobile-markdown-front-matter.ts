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
  if (!fields.trim()) {
    return body
  }
  // A fence longer than any `~` run in the fields, so a field line can't close it.
  const longest = (fields.match(/~+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 3)
  const codeFence = '~'.repeat(longest + 1)
  return `${codeFence}${fence === '---' ? 'yaml' : 'toml'}\n${fields}${codeFence}\n\n${body}`
}
