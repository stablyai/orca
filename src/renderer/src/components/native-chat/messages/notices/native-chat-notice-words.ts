/** A notice's words: what happened, then what it means or what to do about it. Untitled words are plain text. */
export type NativeChatNoticeWords = { title?: string; detail?: string }

const TITLE_MAX_LENGTH = 90

/** A sentence as a title: no closing period. */
export function nativeChatNoticeTitle(sentence: string): string {
  return sentence.trim().replace(/(?<![.。])[.。]$/u, '')
}

/** Leads with the first sentence when it is short enough to be a title. */
export function nativeChatNoticeWords(text: string, language: string): NativeChatNoticeWords {
  if (typeof Intl.Segmenter !== 'function') {
    return { detail: text }
  }
  const [first] = new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text)
  const lead = first?.segment.trim() ?? ''
  const detail = text.slice(first?.segment.length ?? 0).trim()
  return lead && lead.length <= TITLE_MAX_LENGTH
    ? { title: nativeChatNoticeTitle(lead), ...(detail ? { detail } : {}) }
    : { detail: text }
}
