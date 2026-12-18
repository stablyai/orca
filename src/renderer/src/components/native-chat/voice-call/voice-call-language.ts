// Words frequent in one language and rare in the others, enough to tell a short reply apart.
const MARKERS: Record<string, readonly string[]> = {
  en: ['the', 'and', 'is', 'are', 'you', 'that', 'with', 'this', 'it', 'of', 'to', 'have'],
  fr: ['le', 'la', 'les', 'et', 'est', 'vous', 'que', 'avec', 'pour', 'une', 'des', 'je', 'pas'],
  es: ['el', 'los', 'y', 'es', 'que', 'con', 'para', 'una', 'por', 'está', 'pero', 'muy'],
  de: ['der', 'die', 'das', 'und', 'ist', 'sie', 'mit', 'nicht', 'ein', 'eine', 'ich', 'auf'],
  pt: ['o', 'os', 'e', 'é', 'que', 'com', 'para', 'uma', 'não', 'você', 'está', 'mas'],
  it: ['il', 'gli', 'e', 'è', 'che', 'con', 'per', 'una', 'non', 'sono', 'della', 'anche']
}
const MIN_MARKER_HITS = 2

/** The reply's language as a BCP-47 base tag, or null when the text gives no clear answer. */
export function detectSpokenLanguage(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}]+/gu) ?? []
  let best: { language: string; hits: number } | null = null
  let tied = false
  for (const [language, markers] of Object.entries(MARKERS)) {
    const hits = words.filter((word) => markers.includes(word)).length
    if (!best || hits > best.hits) {
      best = { language, hits }
      tied = false
    } else if (hits === best.hits) {
      tied = true
    }
  }
  return best && !tied && best.hits >= MIN_MARKER_HITS ? best.language : null
}
