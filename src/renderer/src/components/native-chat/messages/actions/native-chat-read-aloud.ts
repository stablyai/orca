/** Pure helpers behind the Read Aloud row action: speech text cleanup, language guess, voice pick. */

export type SpeechLanguage = 'ko-KR' | 'ja-JP' | 'zh-CN' | 'en-US'

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/g
const KANA = /[\u3040-\u30FF\u31F0-\u31FF]/g
const HAN = /[\u3400-\u4DBF\u4E00-\u9FFF]/g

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

/** Markdown stripped down to what sounds right when read aloud; empty when nothing is speakable. */
export function prepareReadAloudText(markdown: string): string {
  let text = markdown
  // Code blocks are noise spoken out loud; drop them whole, fences included.
  text = text.replace(/```[\s\S]*?```/g, ' ')
  text = text.replace(/~~~[\s\S]*?~~~/g, ' ')
  // Inline code: speak the code itself, without backticks.
  text = text.replace(/`([^`]*)`/g, '$1')
  // Images have nothing to say; links keep their label.
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  // Reference-style link definitions.
  text = text.replace(/^\s*\[[^\]]+\]:\s*\S+.*$/gm, ' ')
  text = text.replace(/<[^>]+>/g, ' ')
  // Table separator rows and cell pipes.
  text = text.replace(/^\s*\|?(?:\s*:?-+:?\s*\|)+\s*:?-+:?\s*\|?\s*$/gm, ' ')
  text = text.replace(/\|/g, ' ')
  // Heading, quote and list markers at line start.
  text = text.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|(?:[-*+]|\d+[.)])\s+)/gm, '')
  // Horizontal rules.
  text = text.replace(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gm, ' ')
  // Emphasis markers, leaving intra-word underscores alone.
  text = text.replace(/(\*\*|__|~~)/g, '')
  text = text.replace(/\*/g, '')
  text = text.replace(/(?<!\w)_+|_+(?!\w)/g, '')
  return text.replace(/\s+/g, ' ').trim()
}

export interface SpeechVoiceLike {
  lang: string
  name: string
  default?: boolean
}

/** Best available voice for a BCP-47 language: exact default, exact, same-language default, same-language. */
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
