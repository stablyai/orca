// Pure HTML helpers for Gmail drafts: entity escaping, body-closing insertion, attribution, and
// XSS-safe quoted/forwarded blocks.
import { header, type Message } from './google-gmail-message'
import {
  FORCED_VISIBLE_ATTRIBUTION_STYLE,
  scanHtmlBodyContext,
  type HtmlBodyScanResult
} from './gmail-html-scanner'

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

function insertHtmlFragment(html: string, fragment: string, ctx: HtmlBodyScanResult): string {
  const payload = ctx.closingTagsAtTarget ? `${ctx.closingTagsAtTarget}\n${fragment}` : fragment
  const target = ctx.closingBodyIndex !== -1 ? ctx.closingBodyIndex : ctx.unclosedMarkupIndex
  return target === -1
    ? `${html}\n${payload}`
    : `${html.slice(0, target)}\n${payload}\n${html.slice(target)}`
}

/** Inserts a fragment right before the last closing `</body>` tag, or appends it when none exists. */
export function appendHtmlFragment(html: string, fragment: string): string {
  return insertHtmlFragment(html, fragment, scanHtmlBodyContext(html))
}

export function withAskedByHtml(html: string, line: string | null): string {
  if (!line) {
    return html
  }
  const ctx = scanHtmlBodyContext(html, line)
  if (ctx.hasRootAttribution) {
    return html
  }
  const footer = ctx.hasStyleBlock
    ? `<p style="${FORCED_VISIBLE_ATTRIBUTION_STYLE}">${escapeHtml(line)}</p>`
    : `<p>${escapeHtml(line)}</p>`
  return insertHtmlFragment(html, footer, ctx)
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
