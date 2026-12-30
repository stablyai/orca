import { extractFrontMatter } from '../../../../src/shared/markdown/markdown-front-matter'
import { withoutByteOrderMark } from '../../../../src/shared/text/byte-order-mark'

/** Front matter as a code block: read as Markdown, its closing `---` turns the fields into a heading. */
export function withFrontMatterAsCode(content: string): string {
  const frontMatter = extractFrontMatter(content)
  if (!frontMatter) {
    return withoutByteOrderMark(content)
  }
  const { raw, body } = frontMatter
  // Fields sit between the opening delimiter line and the closing one.
  const fields = raw.slice(raw.indexOf('\n') + 1, raw.trimEnd().lastIndexOf('\n') + 1)
  // As many lines as the file's own, so a place in one is the same place in the other.
  if (!fields.trim()) {
    return raw.replace(/[^\n]/g, '') + body
  }
  // A fence longer than any `~` run in the fields, so a field line can't close it.
  const longest = (fields.match(/~+/g) ?? []).reduce((most, run) => Math.max(most, run.length), 3)
  const codeFence = '~'.repeat(longest + 1)
  const language = /^\uFEFF?\+/.test(raw) ? 'toml' : 'yaml'
  return `${codeFence}${language}\n${fields}${codeFence}\n${body}`
}
