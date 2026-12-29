import type { Tag } from 'orca/chat'

const escaped = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

/** Orca's simple Markdown as the HTML that Telegram takes: bold, italic, struck, code, links, quotes
 *  and lists. */
export function toHtml(text: string, tags: readonly Tag[] = []): string {
  // First, as `offset` counts in the text as it came. No other text has these two characters.
  let marked = text
  for (const { offset, length, person } of tags.toReversed()) {
    const name = marked.slice(offset, offset + length)
    marked = `${marked.slice(0, offset)}\uE000${person}|${name}\uE001${marked.slice(offset + length)}`
  }
  const kept: string[] = []
  const keep = (html: string): string => `\uE002${kept.push(html) - 1}\uE003`
  const html = escaped(marked)
    .replace(
      /^( *)(`{3,}|~{3,})([^\n`]*)\n([\s\S]*?)\n?^\1\2[`~]*[ \t]*$/gm,
      (_all, _in, _fence, lang, code) =>
        keep(
          lang.trim()
            ? `<pre><code class="language-${lang.trim().replaceAll('"', '')}">${code}</code></pre>`
            : `<pre>${code}</pre>`
        )
    )
    .replace(/(?<![\\`])(`+)(?!`)(.+?)(?<!`)\1(?!`)/g, (_all, _ticks, code) =>
      keep(`<code>${code.trim()}</code>`)
    )
    .replace(/\\([\\`*_~[\]<>#|()!.+-])/g, (_all, sign) => keep(sign))
    .replace(
      /\[([^\]\n]+)\]\((?:&lt;)?([a-z]+:[^\s)]+?)(?:&gt;)?(?: "[^"\n]*")?\)/gi,
      (_all, label, url) =>
        `${keep(`<a href="${url.replaceAll('"', '&quot;')}">`)}${label}${keep('</a>')}`
    )
    .replace(/\*\*(?=\S)([^]+?)(?<=\S)\*\*/g, '<b>$1</b>')
    .replace(/~~(?=\S)([^]+?)(?<=\S)~~/g, '<s>$1</s>')
    .replace(/(?<![\w*])\*(?=\S)([^*\n]+)(?<=\S)\*(?![\w*])/g, '<i>$1</i>')
    .replace(/(?<![\w_])_(?=\S)([^_\n]+)(?<=\S)_(?![\w_])/g, '<i>$1</i>')
    .replace(/^( *)[-*+] /gm, '$1• ')
    .replace(
      /(?:^&gt; ?.*(?:\n|$))+/gm,
      (quote) => `<blockquote>${quote.replace(/^&gt; ?/gm, '').trimEnd()}</blockquote>\n`
    )
    .replace(/\uE000(\d+)\|([^\uE001]*)\uE001/g, '<a href="tg://user?id=$1">$2</a>')
  let whole = html
  while (/\uE002\d+\uE003/.test(whole)) {
    whole = whole.replace(/\uE002(\d+)\uE003/g, (_all, index) => kept[Number(index)] ?? '')
  }
  return whole.trimEnd()
}

/** When Telegram does not take the HTML. */
export const toPlain = (html: string): string =>
  html
    .replace(/<[^>]*>/g, '')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
