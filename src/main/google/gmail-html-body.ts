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

const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isHtmlSpace(code: number): boolean {
  return code === 9 || code === 10 || code === 12 || code === 13 || code === 32
}

function toLowerAscii(code: number): number {
  return code >= 65 && code <= 90 ? code + 32 : code
}

function matchesAsciiLower(text: string, index: number, lowerTarget: string): boolean {
  if (index + lowerTarget.length > text.length) {
    return false
  }
  for (let j = 0; j < lowerTarget.length; j += 1) {
    if (toLowerAscii(text.charCodeAt(index + j)) !== lowerTarget.charCodeAt(j)) {
      return false
    }
  }
  return true
}

function matchClosingTagEnd(html: string, start: number, lowerTagName: string): number {
  if (!matchesAsciiLower(html, start + 2, lowerTagName)) {
    return -1
  }
  let pos = start + 2 + lowerTagName.length
  while (pos < html.length && isHtmlSpace(html.charCodeAt(pos))) {
    pos += 1
  }
  return pos < html.length && html.charCodeAt(pos) === 62 ? pos + 1 : -1
}

function skipRawTextElement(html: string, start: number, lowerTagName: string): number {
  let i = start
  while (i < html.length) {
    const next = html.indexOf('</', i)
    if (next === -1) {
      return html.length
    }
    const end = matchClosingTagEnd(html, next, lowerTagName)
    if (end !== -1) {
      return end
    }
    i = next + 2
  }
  return html.length
}

function scanOpenTag(
  html: string,
  start: number
): { end: number; tagName: string; selfClosing: boolean } {
  const len = html.length
  let pos = start + 1
  while (pos < len) {
    const code = html.charCodeAt(pos)
    if (isHtmlSpace(code) || code === 47 || code === 62) {
      break
    }
    pos += 1
  }
  const tagName = html.slice(start + 1, pos).toLowerCase()
  let expectAttrValue = false
  let selfClosing = false

  while (pos < len) {
    const code = html.charCodeAt(pos)
    if (isHtmlSpace(code)) {
      selfClosing = false
      pos += 1
      continue
    }
    if (code === 62) {
      return { end: pos + 1, tagName, selfClosing }
    }
    if (expectAttrValue) {
      selfClosing = false
      expectAttrValue = false
      if (code === 34 || code === 39) {
        const closeQuote = html.indexOf(code === 34 ? '"' : "'", pos + 1)
        if (closeQuote === -1) {
          return { end: len, tagName, selfClosing: false }
        }
        pos = closeQuote + 1
      } else {
        while (pos < len) {
          const valueCode = html.charCodeAt(pos)
          if (isHtmlSpace(valueCode) || valueCode === 62) {
            break
          }
          pos += 1
        }
      }
      continue
    }
    if (code === 61) {
      selfClosing = false
      expectAttrValue = true
      pos += 1
      continue
    }
    selfClosing = code === 47
    pos += 1
  }

  return { end: len, tagName, selfClosing: false }
}

function skipSpecialMarkup(html: string, start: number, nextCode: number): number {
  if (nextCode === 33) {
    if (html.startsWith('<!--', start)) {
      const end = html.indexOf('-->', start + 4)
      return end === -1 ? -1 : end + 3
    }
    if (html.startsWith('<![CDATA[', start)) {
      const end = html.indexOf(']]>', start + 9)
      return end === -1 ? -1 : end + 3
    }
  }
  const end = html.indexOf('>', start + 2)
  return end === -1 ? -1 : end + 1
}

function findLastClosingBodyIndex(html: string): number {
  const len = html.length
  let lastIndex = -1
  let i = 0

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1 || lt + 1 >= len) {
      break
    }
    i = lt
    const next = html.charCodeAt(i + 1)
    if (next === 33 || next === 63) {
      const end = skipSpecialMarkup(html, i, next)
      if (end === -1) {
        break
      }
      i = end
    } else if (next === 47) {
      const end = matchClosingTagEnd(html, i, 'body')
      if (end !== -1) {
        lastIndex = i
        i = end
      } else {
        i += 2
      }
    } else if (isAsciiLetter(next)) {
      const tag = scanOpenTag(html, i)
      i = tag.end
      if (!tag.selfClosing && RAW_TEXT_TAGS.has(tag.tagName)) {
        i = skipRawTextElement(html, i, tag.tagName)
      }
    } else {
      i += 1
    }
  }

  return lastIndex
}

/** Inserts a fragment right before the last closing `</body>` tag, or appends it when none exists. */
export function appendHtmlFragment(html: string, fragment: string): string {
  const lastIndex = findLastClosingBodyIndex(html)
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
