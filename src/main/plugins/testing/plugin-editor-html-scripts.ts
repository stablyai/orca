/** The scripts an editor's HTML document runs, read as Chromium would for `orca plugin check`. */
import { htmlStartTagEnd } from '../../../shared/text/html-start-tag-end'

export type HtmlScript = { text: string; module: boolean; lineOffset: number }
export type HtmlScriptSrc = { src: string; module: boolean; line: number; column: number }
/** An import map's `imports`: bare specifier, or a prefix ending in `/`, to a URL. */
export type HtmlImportMap = Record<string, string>

// Chromium's JavaScript MIME types; any other `type` is a data block it never runs.
const JS_TYPES = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'application/ecmascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript'
])

// Chromium also ends a comment at `<!-->`, `<!--->` and `--!>`.
const HTML_COMMENT = /<!--(?:-?>|[\s\S]*?--!?>)/y
const HTML_SCRIPT_NAME = /script(?=[\t\n\f\r />])/iy
const HTML_RAW_TEXT_NAME = /(style|textarea|title)(?=[\t\n\f\r />])/iy
const HTML_ATTRIBUTE =
  /([^\t\n\f\r /=>]+)(?:[\t\n\f\r ]*=[\t\n\f\r ]*(?:"([^"]*)"|'([^']*)'|([^\t\n\f\r >]*)))?/g

export function lineColumn(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset).split('\n')
  return { line: before.length, column: (before.at(-1)?.length ?? 0) + 1 }
}

function readAttributes(attributes: string): Map<string, string> {
  const result = new Map<string, string>()
  for (const match of attributes.matchAll(HTML_ATTRIBUTE)) {
    const name = match[1]!.toLowerCase()
    if (!result.has(name)) {
      result.set(name, match[2] ?? match[3] ?? match[4] ?? '')
    }
  }
  return result
}

function findCloseTag(
  html: string,
  tag: string,
  from: number
): { index: number; end: number } | null {
  const pattern = new RegExp(`</${tag}(?=[\\t\\n\\f\\r />])`, 'gi')
  pattern.lastIndex = from
  const index = pattern.exec(html)?.index ?? -1
  const gt = index === -1 ? -1 : html.indexOf('>', index)
  return gt === -1 ? null : { index, end: gt + 1 }
}

function importsOf(json: string): HtmlImportMap {
  try {
    const parsed: unknown = JSON.parse(json)
    const imports =
      typeof parsed === 'object' && parsed !== null && 'imports' in parsed ? parsed.imports : null
    if (typeof imports !== 'object' || imports === null) {
      return {}
    }
    return Object.fromEntries(
      Object.entries(imports).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  } catch {
    return {}
  }
}

/** Inline and `src` scripts Chromium runs, and the document's import map. */
export function readHtmlScripts(html: string): {
  inline: HtmlScript[]
  srcs: HtmlScriptSrc[]
  importMap: HtmlImportMap
} {
  const inline: HtmlScript[] = []
  const srcs: HtmlScriptSrc[] = []
  const importMap: HtmlImportMap = {}
  for (let i = 0; i < html.length;) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      break
    }
    if (html.startsWith('<!--', lt)) {
      HTML_COMMENT.lastIndex = lt
      if (!HTML_COMMENT.test(html)) {
        break
      }
      i = HTML_COMMENT.lastIndex
      continue
    }
    if (!/[a-z]/i.test(html[lt + 1] ?? '')) {
      i = lt + 1
      continue
    }
    const tagEnd = htmlStartTagEnd(html, lt + 1)
    if (tagEnd === -1) {
      break
    }
    HTML_SCRIPT_NAME.lastIndex = lt + 1
    if (HTML_SCRIPT_NAME.test(html)) {
      const bodyStart = tagEnd + 1
      const close = findCloseTag(html, 'script', bodyStart)
      if (!close) {
        break
      }
      const attrs = readAttributes(html.slice(lt + '<script'.length, tagEnd))
      const body = html.slice(bodyStart, close.index)
      const type = (attrs.get('type') ?? '').trim().toLowerCase()
      if (type === 'importmap') {
        Object.assign(importMap, importsOf(body))
      } else if (JS_TYPES.has(type)) {
        const module = type === 'module'
        const src = attrs.get('src') ?? null
        if (src !== null) {
          srcs.push({ src, module, ...lineColumn(html, lt) })
        } else if (body.trim()) {
          inline.push({ text: body, module, lineOffset: lineColumn(html, bodyStart).line - 1 })
        }
      }
      i = close.end
      continue
    }
    // Why skip `/>`: in inline SVG `<style/>` is self-closing and must not swallow later scripts.
    HTML_RAW_TEXT_NAME.lastIndex = lt + 1
    const rawTag = html[tagEnd - 1] !== '/' ? HTML_RAW_TEXT_NAME.exec(html) : null
    if (rawTag) {
      const close = findCloseTag(html, rawTag[1]!, tagEnd + 1)
      if (!close) {
        break
      }
      i = close.end
      continue
    }
    i = tagEnd + 1
  }
  return { inline, srcs, importMap }
}

/** The import map's target for a bare specifier: an exact key, else the longest `/` prefix. */
export function resolveImportMapSpecifier(map: HtmlImportMap, specifier: string): string | null {
  if (Object.hasOwn(map, specifier)) {
    return map[specifier]!
  }
  const prefix = Object.keys(map)
    .filter((key) => key.endsWith('/') && specifier.startsWith(key))
    .sort((a, b) => b.length - a.length)[0]
  return prefix === undefined ? null : map[prefix] + specifier.slice(prefix.length)
}
