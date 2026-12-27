import { markdownToTelegramHtml, stripTelegramHtml } from '../telegram/telegram-format'

const LINK = /<a href="([^"]*)">([^]*?)<\/a>/g
const QUOTE = /<blockquote>([^]*?)<\/blockquote>/g

const bareAddress = (address: string): string =>
  address.replace(/^(?:https?:\/\/|mailto:)|\/$/gi, '')

/** A Markdown reply as Messages can show it, since it draws no Markdown: marks go, and a link keeps its address. */
export function imessagePlainText(markdown: string): string {
  const html = markdownToTelegramHtml(markdown)
    .replace(LINK, (_link, address: string, label: string) =>
      bareAddress(label) === bareAddress(address)
        ? label
        : `${label} (${address.replace(/^mailto:/i, '')})`
    )
    .replace(QUOTE, (_quote, text: string) => text.replace(/^/gm, '&gt; '))
    // Without its line, struck text would read as still true.
    .replace(/<\/?s>/g, '~~')
  // An empty code block leaves nothing, and Messages can't send that.
  return stripTelegramHtml(html) || markdown
}
