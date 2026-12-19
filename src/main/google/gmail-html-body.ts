// Pure HTML helpers for Gmail drafts: entity escaping, body-closing insertion, attribution, and
// XSS-safe quoted/forwarded blocks.
import { header, type Message } from './google-gmail-message'
import { htmlToText } from './google-html-text'

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char)
}

const CLOSING_BODY = /<\/body\s*>/gi

/** Inserts a fragment right before the last closing `</body>` tag, or appends it when none exists. */
export function appendHtmlFragment(html: string, fragment: string): string {
  let lastIndex = -1
  for (const match of html.matchAll(CLOSING_BODY)) {
    if (match.index !== undefined) {
      lastIndex = match.index
    }
  }
  return lastIndex === -1
    ? `${html}\n${fragment}`
    : `${html.slice(0, lastIndex)}\n${fragment}\n${html.slice(lastIndex)}`
}

export function withAskedByHtml(html: string, line: string | null): string {
  if (!line || htmlToText(html).toLowerCase().includes(line.toLowerCase())) {
    return html
  }
  return appendHtmlFragment(html, `<p>${escapeHtml(line)}</p>`)
}

export function quotedHtml(message: Message, plainBody: string): string {
  const when = header(message, 'Date') ?? ''
  const who = header(message, 'From') ?? ''
  const body = escapeHtml(plainBody).replace(/\r?\n/g, '<br>')
  return `<div class="gmail_quote"><div>On ${escapeHtml(when)}, ${escapeHtml(who)} wrote:</div><blockquote style="margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex">${body}</blockquote></div>`
}

export function forwardedHtml(message: Message, plainBody: string): string {
  const cc = header(message, 'Cc')
  const meta = [
    '---------- Forwarded message ---------',
    `From: ${escapeHtml(header(message, 'From') ?? '')}`,
    `Date: ${escapeHtml(header(message, 'Date') ?? '')}`,
    `Subject: ${escapeHtml(header(message, 'Subject') ?? '')}`,
    `To: ${escapeHtml(header(message, 'To') ?? '')}`,
    ...(cc ? [`Cc: ${escapeHtml(cc)}`] : [])
  ].join('<br>')
  const body = escapeHtml(plainBody).replace(/\r?\n/g, '<br>')
  return `<div class="gmail_quote"><div>${meta}</div><br><div>${body}</div></div>`
}
