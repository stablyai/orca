import { markdownToTelegramHtml, stripTelegramHtml } from '../telegram/telegram-format'

const LINK = /<a href="([^"]*)">([^]*?)<\/a>/g
const QUOTE = /<blockquote>([^]*?)<\/blockquote>/g

const bareAddress = (address: string): string =>
  address.replace(/^(?:https?:\/\/|mailto:)|\/$/gi, '')

/** A Markdown reply as Messages can show it, since it draws no Markdown: marks go, and a link keeps its address. */
export function imessagePlainText(markdown: string): string {
  const html = markdownToTelegramHtml(markdown, 'plain')
    .replace(LINK, (_link, href: string, label: string) => {
      const address = href.replace(/^mailto:/i, '')
      // The label may name another scheme or path, so the address is what stays.
      return bareAddress(label) === bareAddress(href) ? address : `${label} (${address})`
    })
    .replace(QUOTE, (_quote, text: string) => text.replace(/^/gm, '&gt; '))
    // Without its line, struck text would read as still true.
    .replace(/<\/?s>/g, '~~')
  const text = stripTelegramHtml(html)
  // An empty code block leaves nothing, and Messages can't send that.
  return text.trim() ? text : markdown
}
