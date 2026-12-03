import { decodeHtmlEntities } from '../../shared/text/html-entities'

// An HTML email or file as plain text: block ends become line breaks, tags go, entities are decoded.
export function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(
        /<!--[\s\S]*?-->|<(script|style|head)(?=[\s/>])(?:[^<>"']|"[^"]*"|'[^']*')*>[\s\S]*?<\/\1\s*>|<(?:[^<>"']|"[^"]*"|'[^']*')+>/gi,
        (tag, hidden: string | undefined) => {
          if (tag.startsWith('<!--') || hidden) {
            return ''
          }
          if (
            /^<br(?=[\s/>])/i.test(tag) ||
            /^<\/(p|div|li|tr|h[1-6]|blockquote)\s*>$/i.test(tag)
          ) {
            return '\n'
          }
          return /^<li(?=[\s/>])/i.test(tag) ? '- ' : ''
        }
      )
      // A plain space, not U+00A0, so the line-end trim below strips it.
      .replace(/&nbsp;/gi, ' ')
  )
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
