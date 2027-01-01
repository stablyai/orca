import type { PhrasingContent } from 'mdast'
import { jiraInlineCode } from '#shared/jira/jira-table-code'
import { escapeMarkdownTextLinkDestination } from './adf-media-destination'

// The `&` of text that Markdown would read as a character entity.
const ENTITY_START = /&(?=(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#[xX][\da-fA-F]+);)/g

function escapeLiteral(value: string, inLink: boolean): string {
  return value
    .replace(/[\\`*_~[<>]/g, (char, index: number) =>
      char === '_' &&
      /[\p{L}\p{N}]/u.test(value[index - 1] ?? '') &&
      /[\p{L}\p{N}]/u.test(value[index + 1] ?? '')
        ? char
        : `\\${char}`
    )
    .replace(/]/g, inLink ? '\\]' : ']')
    .replace(ENTITY_START, '\\&')
}

function escapeBlockMarkers(value: string, lineStart: boolean): string {
  return value
    .replace(
      // A literal GFM table delimiter can hide fields beyond the header width.
      /^([ \t]*)([#>+=-]|\d+[.)]|[|:](?=[ \t:]*-[ \t:|-]*$))/gm,
      (_match, indent: string, marker: string, offset: number) =>
        offset === 0 && !lineStart ? _match : `${indent}${marker.slice(0, -1)}\\${marker.at(-1)}`
    )
    .replace(/^( {4}| {0,3}\t)/gm, (indent, _capture, offset: number) =>
      offset === 0 && !lineStart ? indent : indent === '\t' ? '&#9;' : `&#32;${indent.slice(1)}`
    )
}

function escapeDestinationEntities(value: string): string {
  return value.replace(ENTITY_START, '&amp;')
}

type InlineToken = {
  value: string
  url?: string
  explicitLink?: boolean
  literal?: boolean
  style?: 'open' | 'close'
}

function inlineTokens(
  nodes: PhrasingContent[],
  inLink: boolean,
  inTable: boolean,
  tokens: InlineToken[]
): void {
  for (const [index, node] of nodes.entries()) {
    switch (node.type) {
      case 'text':
        tokens.push({ value: escapeLiteral(node.value, inLink), literal: true })
        break
      case 'jiraAutolink':
        tokens.push({ value: node.value, url: node.url })
        break
      // Jira's parser has no math syntax; shared chat-math types still add inlineMath to mdast.
      case 'jiraMedia':
      case 'html':
      case 'inlineMath':
        tokens.push({ value: node.value })
        break
      case 'inlineCode':
        tokens.push({ value: jiraInlineCode(node.value, inTable) })
        break
      case 'break':
        tokens.push({ value: inTable ? '<br>' : '\n' })
        break
      case 'link': {
        const url = escapeMarkdownTextLinkDestination(node.url)
        if (url) {
          tokens.push({ value: '[', explicitLink: true })
        }
        inlineTokens(node.children, true, inTable, tokens)
        if (url) {
          tokens.push({ value: `](${escapeDestinationEntities(url)})` })
        }
        break
      }
      case 'strong':
      case 'emphasis':
      case 'delete': {
        // Different markers keep adjacent strong/emphasis runs separate without reparsing.
        const before = nodes[index - 1]
        const after = nodes[index + 1]
        const intraword =
          node.type === 'emphasis' &&
          ((before?.type === 'text' && /[\p{L}\p{N}]$/u.test(before.value)) ||
            (after?.type === 'text' && /^[\p{L}\p{N}]/u.test(after.value)))
        const marker =
          node.type === 'strong' ? '**' : node.type === 'delete' ? '~~' : intraword ? '*' : '_'
        tokens.push({ value: marker, style: 'open' })
        inlineTokens(node.children, inLink, inTable, tokens)
        tokens.push({ value: marker, style: 'close' })
        break
      }
      case 'linkReference':
        inlineTokens(node.children, inLink, inTable, tokens)
        break
      case 'footnoteReference':
      case 'image':
      case 'imageReference':
        break
    }
  }
}

function supportsBareAutolink(value: string): boolean {
  const authority = /^(?:https?:\/\/|www\.)([^/?#]*)/i.exec(value)?.[1]
  if (authority === undefined) {
    // Narrower than GFM's bare email: the CJK emphasis pass can claim an underscore before the email literal.
    return /^[-.a-zA-Z0-9+]+@[-\w]+(?:\.[A-Za-z0-9][-\w]*)+$/.test(value) && !/[-\d_]$/.test(value)
  }
  return /^[\p{L}\p{N}][\p{L}\p{N}.-]*(?::[0-9]+)?$/u.test(authority)
}

function supportsUriAutolink(value: string): boolean {
  for (const char of value) {
    if (char.charCodeAt(0) <= 0x20 || char === '<' || char === '>') {
      return false
    }
  }
  return true
}

/** Per token, whether whitespace or the end follows it: a bare address may only end there. */
function rightBoundaries(tokens: InlineToken[]): boolean[] {
  const boundaries: boolean[] = []
  let boundary = true
  for (let index = tokens.length - 1; index >= 0; index--) {
    boundaries[index] = boundary
    if (tokens[index].value) {
      boundary = /^\s/u.test(tokens[index].value)
    }
  }
  return boundaries
}

function explicitLink(label: string, destination: string): string | null {
  const url = escapeMarkdownTextLinkDestination(destination)
  return url ? `[${escapeLiteral(label, true)}](${escapeDestinationEntities(url)})` : null
}

/** Escape literal text and write each address in the shortest form that reads back as the same link. */
function escapeTokens(tokens: InlineToken[], heading: boolean): InlineToken[] {
  const rightBoundary = rightBoundaries(tokens)
  const rendered: InlineToken[] = []
  let boundary = true
  let lineStart = true
  for (const [index, token] of tokens.entries()) {
    if (!token.value) {
      continue
    }
    let value = token.value
    if (token.literal) {
      value = heading ? value.replace(/#/g, '\\#') : escapeBlockMarkers(value, lineStart)
    }
    let opensBracket = token.explicitLink
    if (token.url && !(boundary && rightBoundary[index] && supportsBareAutolink(value))) {
      if (/^https?:\/\//i.test(value) && supportsUriAutolink(value)) {
        value = `<${value}>`
      } else {
        const link = explicitLink(value, token.url)
        value = link ?? value
        opensBracket ||= link !== null
      }
    }
    const previous = rendered.at(-1)
    if (opensBracket && previous?.value.endsWith('!')) {
      previous.value = `${previous.value.slice(0, -1)}\\!`
    }
    rendered.push({ ...token, value })
    boundary = /\s$/u.test(value)
    lineStart = value.endsWith('\n')
  }
  return rendered
}

/** Per token, the first character that comes after it. */
function followingCharacters(tokens: InlineToken[]): string[] {
  const following: string[] = []
  let next = ''
  for (let index = tokens.length - 1; index >= 0; index--) {
    following[index] = next
    next = firstCharacter(tokens[index].value)
  }
  return following
}

/** Join the tokens, writing a letter beside a style marker as an entity where the marker would stay literal. */
function joinStyledTokens(tokens: InlineToken[]): string {
  const following = followingCharacters(tokens)
  const output: string[] = []
  let encodeNext = false
  for (const [index, token] of tokens.entries()) {
    let value = token.value
    if (encodeNext) {
      const first = firstCharacter(value)
      value = `${characterEntity(first)}${value.slice(first.length)}`
    }
    encodeNext = false
    const previous = output.at(-1) ?? ''
    const before = lastCharacter(previous)
    const after = following[index]
    if (
      token.style === 'open' &&
      needsFlankingBoundary(before, token.value !== '~~') &&
      /[\p{P}\p{S}]/u.test(after)
    ) {
      output[output.length - 1] = `${previous.slice(0, -before.length)}${characterEntity(before)}`
    }
    if (
      token.style === 'close' &&
      /[\p{P}\p{S}]/u.test(before) &&
      needsFlankingBoundary(after, token.value !== '~~')
    ) {
      encodeNext = true
    }
    output.push(value)
  }
  return output.join('')
}

export function renderInlineMarkdown(
  nodes: PhrasingContent[],
  inTable: boolean,
  heading: boolean
): string {
  const tokens: InlineToken[] = []
  inlineTokens(nodes, false, inTable, tokens)
  return joinStyledTokens(escapeTokens(tokens, heading))
}

function firstCharacter(value: string): string {
  return /^./u.exec(value)?.[0] ?? ''
}

function lastCharacter(value: string): string {
  const last = value.charCodeAt(value.length - 1)
  return value.slice(last >= 0xdc00 && last <= 0xdfff ? -2 : -1)
}

function needsFlankingBoundary(char: string, cjkAttention: boolean): boolean {
  // `~~` keeps the strict word boundary, as older desktop apps read it without the CJK grammar.
  return (
    !!char &&
    !/[\s\p{P}\p{S}]/u.test(char) &&
    !(
      cjkAttention &&
      /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(char)
    )
  )
}

function characterEntity(char: string): string {
  return `&#${char.codePointAt(0)};`
}
