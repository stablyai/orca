/** Pure helpers behind the Read Aloud row action: speech text cleanup, language guess, voice pick. */

import { stripCodeAndComments } from './native-chat-read-aloud-code'
import { parseReferenceDefinitions } from './native-chat-read-aloud-definitions'
import { stripImagesAndLinks } from './native-chat-read-aloud-links'
import { stripLinkDefinitions, unwrapAutolinks } from './native-chat-read-aloud-autolinks'
import { stripEmphasis, stripHorizontalRules } from './native-chat-read-aloud-emphasis'
import { decodeCharacterReferences } from './native-chat-read-aloud-entities'
import { commentMarkdownAllowedTagNames } from '../../../../../../shared/markdown/comment-markdown-sanitize-schema'

export type SpeechLanguage = 'ko-KR' | 'ja-JP' | 'zh-CN' | 'en-US'

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/g
// Kana letters only: the blocks also hold punctuation such as U+30FB (・) and U+30FC (ー), which
// appear in Korean/Chinese text and must not make a reply look Japanese.
const KANA = /[\u3041-\u3096\u309D-\u309F\u30A1-\u30FA\u30FD-\u30FF\u31F0-\u31FF\uFF66-\uFF9D]/g
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/g

/** Replies are bounded before cleanup so no regex runs on unbounded text. */
const MAX_READ_ALOUD_CHARACTERS = 200_000

function countMatches(text: string, pattern: RegExp): number {
  return text.match(pattern)?.length ?? 0
}

/**
 * Guess the language a reply should be spoken in from its script mix.
 * Kana marks Japanese (which also uses Han), Hangul marks Korean, and a reply that mixes
 * Korean with English stays Korean.
 */
export function detectSpeechLanguage(text: string): SpeechLanguage {
  const hangul = countMatches(text, HANGUL)
  const kana = countMatches(text, KANA)
  const han = countMatches(text, HAN)
  if (kana > 0 && kana >= hangul) {
    return 'ja-JP'
  }
  if (hangul > 0 && hangul >= han) {
    return 'ko-KR'
  }
  if (han > 0) {
    return 'zh-CN'
  }
  return 'en-US'
}

/** Blank out Markdown table separator rows (only pipes, dashes, colons and spaces, with a dash). */
function stripTableSeparators(text: string): string {
  return text
    .split('\n')
    .map((line) =>
      /^[\s|:-]+$/.test(line) && line.includes('-') && line.includes('|') ? ' ' : line
    )
    .join('\n')
}

/** Markdown stripped down to what sounds right when read aloud; empty when nothing is speakable. */
export function prepareReadAloudText(markdown: string): string {
  // Private-use sentinels belong to the placeholder stash alone; drop any in the input so
  // placeholders cannot be forged or duplicated.
  let text = markdown.replace(/[\uE000\uE001]/g, '').slice(0, MAX_READ_ALOUD_CHARACTERS)
  // Inline code and backslash-escaped punctuation share the stash: both must survive Markdown
  // cleanup verbatim.
  const stash: string[] = []
  text = stripCodeAndComments(text, stash)
  // Identical escaped characters share one placeholder so reference labels still match after
  // escaping (`[a\*b]` against `[a\*b]: url`).
  const escapeIndex = new Map<string, number>()
  text = text.replace(/\\([!-/:-@[-`{-~])/g, (_match, char: string) => {
    let index = escapeIndex.get(char)
    if (index === undefined) {
      index = stash.length
      stash.push(char)
      escapeIndex.set(char, index)
    }
    return `\uE000${index}\uE001`
  })
  // Reference-style link definitions go before link cleanup: otherwise a shortcut link such as
  // `[docs]` would unwrap the `[docs]: url` definition line itself and leak the URL.
  const whitespaceCode = stash.map((entry) => /\s/.test(entry))
  // Prefix count of placeholders whose code held whitespace, so inline destinations can be
  // validated in O(1): `![plot](`this is prose`)` is visible text, not an image.
  const badPrefix = new Int32Array(text.length + 1)
  let badCount = 0
  for (let position = 0; position < text.length; position += 1) {
    if (text[position] === '\uE000') {
      const close = text.indexOf('\uE001', position + 1)
      if (close !== -1 && whitespaceCode[Number(text.slice(position + 1, close))] === true) {
        badCount += 1
      }
    }
    badPrefix[position + 1] = badCount
  }
  const rejectsWhitespaceCode = (start: number, end: number): boolean =>
    badPrefix[end] > badPrefix[start]
  const definitions = parseReferenceDefinitions(text, (destination) => {
    for (const match of destination.matchAll(/\uE000(\d+)\uE001/g)) {
      if (whitespaceCode[Number(match[1])] === true) {
        return true
      }
    }
    return false
  })
  text = stripLinkDefinitions(text, definitions.lines)
  // Images have nothing to say; links keep their label.
  text = stripImagesAndLinks(text, definitions.labels, rejectsWhitespaceCode)
  // HTML tags; a bare `<` or `>` in prose (comparisons) stays. Autolinks keep their visible label:
  // `<https://example.com>` speaks the URL.
  text = unwrapAutolinks(text)
  // Only tags the native chat renderer knows are markup; anything else (`Array<string>`) is text.
  text = text.replace(/<(\/?)([A-Za-z][^<>\n]*)>/g, (match, _slash: string, rest: string) => {
    const name = /^[A-Za-z][A-Za-z0-9-]*/.exec(rest)?.[0].toLowerCase()
    return name !== undefined && commentMarkdownAllowedTagNames.has(name) ? ' ' : match
  })
  // Table separator rows and cell pipes.
  text = stripTableSeparators(text)
  text = text.replace(/\|/g, ' ')
  // Horizontal rules first: `* * *` would otherwise lose its first marker to list cleanup.
  text = stripHorizontalRules(text)
  // Heading, quote and list markers at line start.
  text = text.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+)/gm, '')
  // Emphasis markers: only matched delimiters go; `2 * 3` and `FOO__BAR` stay as written.
  text = stripEmphasis(text)
  // Decode character references in prose only (code and escapes are still stashed), so `&lt;b&gt;`
  // becomes literal text instead of being taken for a tag.
  text = decodeCharacterReferences(text)
  // Put inline code and escapes back verbatim, after the Markdown cleanup is done with them.
  text = text.replace(/\uE000(\d+)\uE001/g, (_match, index: string) => stash[Number(index)] ?? '')
  return text.replace(/\s+/g, ' ').trim()
}

export type SpeechVoiceLike = {
  lang: string
  name: string
  default?: boolean
  localService?: boolean
}

/**
 * Best local voice for a BCP-47 language: exact default, exact, same-language default,
 * same-language. Only on-device voices (`localService === true`) qualify, so reply text is never
 * sent to a remote speech service.
 */
export function pickVoiceForLanguage<T extends SpeechVoiceLike>(
  voices: readonly T[],
  language: string
): T | undefined {
  const target = language.toLowerCase().replace(/_/g, '-')
  const primary = target.split('-')[0]
  let exactDefault: T | undefined
  let exact: T | undefined
  let primaryDefault: T | undefined
  let primaryMatch: T | undefined
  for (const voice of voices) {
    if (voice.localService !== true) {
      continue
    }
    const lang = voice.lang.toLowerCase().replace(/_/g, '-')
    if (lang === target) {
      if (voice.default) {
        exactDefault ??= voice
      } else {
        exact ??= voice
      }
    } else if (lang === primary || lang.startsWith(`${primary}-`)) {
      if (voice.default) {
        primaryDefault ??= voice
      } else {
        primaryMatch ??= voice
      }
    }
  }
  return exactDefault ?? exact ?? primaryDefault ?? primaryMatch
}
