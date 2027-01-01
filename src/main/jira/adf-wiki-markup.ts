import { stripJiraTableCode } from '#shared/jira/jira-table-code'
import { adfChildren, adfRecord, adfString, type AdfRecord } from './adf-nodes'

const PHRASE_MARKS = new Map([
  ['strong', '*'],
  ['em', '_'],
  ['strike', '-']
])
// Jira prints an error above a {code} block in any other language.
const CODE_LANGUAGES = new Set(
  'actionscript ada applescript sh bash c cpp c++ c# css erlang go groovy haskell java javascript js json lua objc perl php python r ruby scala sql swift visualbasic xml html yaml'.split(
    ' '
  )
)
const WIKI_SYNTAX = new RegExp(
  [
    '[{[\\]|]',
    '(?<![\\p{L}\\p{N}])(?:[*_+!-]|\\?(?=\\?))(?=\\S)', // phrases, images
    '[~^](?=\\S)', // Jira opens super/subscript beside letters and digits too, as in `10^6^`
    '[#*-](?<=^\\s*.)(?=[#*-]*\\s)', // lists
    '\\((?=(?:[-+/!?ixyn]|\\*[rgby]?|on|off)\\))', // icons
    '[:;](?=-?[()DPp](?![\\p{L}\\p{N}]))',
    '\\.(?<=^\\s*(?:h[1-6]|bq).)',
    '&(?=#\\d+;|[a-zA-Z]+;)',
    '\\\\(?![\\p{L}\\p{N}\\s])'
  ].join('|'),
  'gu'
)
const USER_MENTION = /(\\?)(\[~[^\s~[\]|][^[\]|\n]*\])(?!\((?:https?|mailto):)/g
// Private-use characters keep Markdown from reading a mention, such as one with an email address.
const MENTION_OFFSET = 0xfff00
const HIDDEN_MENTION = /[\u{fff21}-\u{fff7e}]/gu
// A backslash before a mention: code keeps it, prose drops it.
const HIDDEN_ESCAPE = '\u{fff01}'
const CODE_SPAN =
  /(?<!`)(`{3,})(?!`)[\s\S]*?\1|(?<!`)(``?)(?!`)(?:[^\n]|\n(?![ \t]*\n))*?(?<!`)\2(?!`)/g
const CODE_MACRO = /(\{(?:code|noformat)(?::[^{}\n]*)?\})/
// Outside the private-use range of hidden mentions.
const CODE_BLOCK = '\u{fff00}'
const WIKI_BLOCK_LINE = /^(?:[ \t]*\u{fff00}|h[1-6]\. )/mu
const WIKI_SOURCE = new RegExp(
  [
    CODE_BLOCK,
    '^[ \\t]*\\{(?:code|noformat|quote|panel|info|tip|note|warning|expand)[:}]',
    '\\{color:',
    '\\{\\{[^{}\\n]+\\}\\}',
    '^(?:h[1-6]|bq)\\. ',
    '^\\*{2,} +\\S',
    '^(?:#+[*-]|[*-]+#)[#*-]* +\\S',
    '^- [^\\n]*\\n-{2,} +\\S', // not a `-- Bob` signature
    '^# [^\\n]*\\n# +\\S',
    '^\\|\\|',
    '\\[[^[\\]|\\n]+\\|(?:[a-z][a-z\\d+.-]*://|mailto:|[#^])',
    '\\[\\^[^[\\]\\n]+\\.\\d*[a-zA-Z]\\w*\\]', // attachments, not footnotes
    '(?<![\\p{L}\\p{N}!])!(?![\\s[])[^!|\\n]+\\.[a-zA-Z]\\w{1,4}(?:\\|[^!\\n]*)?!(?![\\p{L}\\p{N}])'
  ].join('|'),
  'mu'
)
const WIKI_TABLE_ROW = /^\|[^|\n]+\|[^\n]*\|[ \t]*$/m
const MARKDOWN_TABLE_DELIMITER = /^ {0,3}\|?(?:[ \t]*:?-+:?[ \t]*\|)+(?:[ \t]*:?-+:?)?[ \t]*$/m
const MARKDOWN_SOURCE =
  /^ {0,3}(?:```|~~~)|\[[^[\]\\\n]+\]\((?:https?|mailto):|(?<![\p{L}\p{N}*])\*\*[^\s*](?:[^*\n]*[^\s*])?\*\*(?![\p{L}\p{N}*])/mu

function hideMentions(text: string): string {
  return text.replace(
    USER_MENTION,
    (_match, escape: string, mention: string) =>
      (escape && HIDDEN_ESCAPE) +
      mention.replace(/[!-~]/g, (char) => String.fromCodePoint(MENTION_OFFSET + char.charCodeAt(0)))
  )
}

function showMentions(text: string): string {
  return text
    .replaceAll(HIDDEN_ESCAPE, '')
    .replace(HIDDEN_MENTION, (char) =>
      String.fromCodePoint((char.codePointAt(0) ?? 0) - MENTION_OFFSET)
    )
}

/** Code as typed, where a mention is no mention. */
function codeText(node: unknown): string {
  return showMentions(adfString(adfRecord(node).text).replaceAll(HIDDEN_ESCAPE, '\\'))
}

/** Text as Jira shows it verbatim. */
function escapeText(text: string): string {
  return text.replace(WIKI_SYNTAX, (char) =>
    // Jira has no backslash escape for these, or ignores it, as for `|` in a link label.
    '|&\\:;.'.includes(char) ? `&#${char.charCodeAt(0)};` : `\\${char}`
  )
}

function linkHref(node: AdfRecord | undefined): string {
  const link = adfChildren(node?.marks)
    .map(adfRecord)
    .find((mark) => mark.type === 'link')
  return adfString(adfRecord(link?.attrs).href)
}

function styledText(node: AdfRecord, before: string, after: string): string {
  const types = adfChildren(node.marks).map((mark) => adfString(adfRecord(mark).type))
  const isCode = types.includes('code')
  const text = isCode ? codeText(node) : adfString(node.text)
  const core = text.trim()
  const styles = isCode
    ? [['{{', '}}']]
    : types.flatMap((type) => {
        const mark = PHRASE_MARKS.get(type)
        return mark ? [[mark, mark]] : []
      })
  if (!core || styles.length === 0) {
    return escapeText(text)
  }
  const start = text.indexOf(core)
  const end = start + core.length
  // Beside a letter Jira only reads the braced form, as in `{*}bold{*}face`.
  const isolated =
    /[\s.,;:!?()"']$|^$/.test(before + text.slice(0, start)) &&
    /^[\s.,;:!?()"']|^$/.test(text.slice(end) + after)
  const escaped = escapeText(core)
  const styled = styles.reduce(
    (body, [open, close]) => (isolated ? `${open}${body}${close}` : `{${open}}${body}{${close}}`),
    // A closing brace would end `{{code}}` early.
    isCode ? escaped.replaceAll('}', '&#125;') : escaped
  )
  return `${text.slice(0, start)}${styled}${text.slice(end)}`
}

function inlineMarkup(content: unknown, lineBreak: string): string {
  const nodes = adfChildren(content).map(adfRecord)
  let markup = ''
  let link = ''
  nodes.forEach((node, index) => {
    if (node.type === 'hardBreak') {
      markup += lineBreak
      return
    }
    const next = nodes[index + 1]
    const href = linkHref(node)
    const nextHref = linkHref(next)
    const url = showMentions(href).replace(/[\s[\]{}|\\^]/g, encodeURIComponent)
    if (href && node.text === href && href !== link && href !== nextHref) {
      markup += `[${url}]`
      return
    }
    if (href && href !== link) {
      markup += '['
    }
    const before = href === link ? markup.slice(-1) : ''
    const after = href === nextHref ? adfString(next?.text).slice(0, 1) : ''
    markup += styledText(node, before, after)
    link = href
    if (href && href !== nextHref) {
      markup += `|${url}]`
      link = ''
    }
  })
  return markup
}

function codeMarkup(node: AdfRecord): string {
  const text = adfChildren(node.content).map(codeText).join('')
  const language = adfString(adfRecord(node.attrs).language).toLowerCase()
  const highlighted = CODE_LANGUAGES.has(language) && !text.includes('{code}')
  const plain = text.includes('{noformat}') ? 'code' : 'noformat'
  const macro = highlighted ? 'code' : plain
  return `{${highlighted ? `code:${language}` : macro}}\n${text}\n{${macro}}`
}

function listMarkup(node: AdfRecord, parentMarker: string): string {
  const { order } = adfRecord(node.attrs)
  // Wiki lists always start at 1, so other numbers become text.
  const start = typeof order === 'number' && !parentMarker ? order : null
  const marker =
    start === null ? parentMarker + (node.type === 'orderedList' ? '#' : '*') : parentMarker
  return adfChildren(node.content)
    .map((item, index) =>
      adfChildren(adfRecord(item).content)
        .map((child) => blockMarkup(adfRecord(child), marker))
        .join('\n')
        .replace(/^/, start === null ? `${marker} ` : `${start + index}. `)
    )
    .join(start === null ? '\n' : '\n\n')
}

function tableMarkup(node: AdfRecord): string {
  return adfChildren(node.content)
    .map((row) => {
      const cells = adfChildren(adfRecord(row).content).map(adfRecord)
      const border = cells[0]?.type === 'tableHeader' ? '||' : '|'
      const texts = cells.map((cell) =>
        adfChildren(cell.content)
          .map((block) => inlineMarkup(adfRecord(block).content, '\\\\ '))
          .join('')
      )
      return `${border}${texts.map((text) => `${text || ' '}${border}`).join('')}`
    })
    .join('\n')
}

function blockMarkup(node: AdfRecord, listMarker = ''): string {
  switch (node.type) {
    case 'heading':
      return `h${String(adfRecord(node.attrs).level)}. ${inlineMarkup(node.content, ' ')}`
    case 'rule':
      return '----'
    case 'codeBlock':
      return codeMarkup(node)
    case 'bulletList':
    case 'orderedList':
      return listMarkup(node, listMarker)
    case 'table':
      return tableMarkup(node)
    case 'blockquote':
      return `{quote}\n${documentMarkup(node)}\n{quote}`
    default:
      return inlineMarkup(node.content, '\n')
  }
}

function documentMarkup(node: AdfRecord): string {
  return adfChildren(node.content)
    .map((block) => blockMarkup(adfRecord(block)))
    .join('\n\n')
}

/** Each paired {code} or {noformat} block becomes one CODE_BLOCK; an unclosed macro is prose. */
function collapseCodeBlocks(text: string): string {
  const parts = text.split(CODE_MACRO)
  const lastClosers = new Map(
    ['{code}', '{noformat}'].map((macro) => [macro, parts.lastIndexOf(macro)])
  )
  let collapsed = ''
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]
    const closer = part.startsWith('{code') ? '{code}' : '{noformat}'
    const isMacro = index % 2 === 1
    if (isMacro && (lastClosers.get(closer) ?? -1) > index) {
      index = parts.indexOf(closer, index + 1)
      collapsed += CODE_BLOCK
    } else {
      collapsed += part
    }
  }
  return collapsed
}

function wikiProse(text: string): string {
  return collapseCodeBlocks(stripJiraTableCode(text).replace(CODE_SPAN, ''))
}

function isWikiSource(prose: string): boolean {
  return (
    WIKI_SOURCE.test(prose) || (WIKI_TABLE_ROW.test(prose) && !MARKDOWN_TABLE_DELIMITER.test(prose))
  )
}

/** Whether a stored Server/DC body is Markdown, as Orca used to send it. */
export function isMarkdownSource(text: string): boolean {
  return MARKDOWN_SOURCE.test(text) && !isWikiSource(wikiProse(text))
}

/** Converts Markdown typed in Orca into the wiki markup Server/DC stores; typed wiki markup is kept. */
export async function markdownToWikiMarkup(text: string): Promise<string> {
  const prose = wikiProse(text)
  if (
    WIKI_BLOCK_LINE.test(prose) ||
    (isWikiSource(prose) && !MARKDOWN_SOURCE.test(collapseCodeBlocks(text)))
  ) {
    return text
  }
  const { markdownToAdf } = await import('./markdown-adf')
  return showMentions(documentMarkup(await markdownToAdf(hideMentions(text))))
}
