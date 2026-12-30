/** A notice's words: what happened, then what it means or what to do about it. */
export type NativeChatNoticeWords = { title: string; detail?: string }

const TITLE_MAX_LENGTH = 90

/** Leads with the first sentence when it is short enough to be a title and more follows it. */
export function nativeChatNoticeWords(text: string, language: string): NativeChatNoticeWords {
  const [first] = new Intl.Segmenter(language, { granularity: 'sentence' }).segment(text)
  const lead = first?.segment.trim() ?? ''
  const detail = text.slice(first?.segment.length ?? 0).trim()
  return lead && detail && lead.length <= TITLE_MAX_LENGTH
    ? { title: lead.replace(/[.。]$/u, ''), detail }
    : { title: text }
}
