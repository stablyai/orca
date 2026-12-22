const CHUNK_CHARS = 1_800
const MAX_BATCH_SEGMENTS = 64

export type TranslationChunk = { separator: string; text: string }

const TARGET_LANGUAGES = new Map<string, string>([
  ['zh', 'zh-Hans'],
  ['zh-cn', 'zh-Hans'],
  ['zh-sg', 'zh-Hans'],
  ['zh-hans', 'zh-Hans'],
  ['zh-tw', 'zh-Hant'],
  ['zh-hk', 'zh-Hant'],
  ['zh-mo', 'zh-Hant'],
  ['zh-hant', 'zh-Hant'],
  ['en', 'en'],
  ['ja', 'ja']
])

export function normalizeTargetLanguage(tag: unknown): string {
  if (typeof tag !== 'string') {
    return 'zh-Hans'
  }
  const value = tag.trim().toLowerCase()
  if (!value || value === 'auto') {
    return 'zh-Hans'
  }
  const normalized = TARGET_LANGUAGES.get(value)
  if (!normalized) {
    throw new Error('Unsupported translation target language')
  }
  return normalized
}

const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff

export function splitForTranslation(text: string): {
  chunks: TranslationChunk[]
  trailing: string
} {
  const chunks: TranslationChunk[] = []
  let pendingSeparator = ''
  let current = ''
  const flush = () => {
    if (!current) {
      return
    }
    chunks.push({ separator: pendingSeparator, text: current })
    pendingSeparator = ''
    current = ''
  }
  const tokens = text.match(/\s+|\S+/g) ?? []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (/^\s+$/.test(token)) {
      const next = tokens[index + 1]
      if (
        current &&
        token === ' ' &&
        next !== undefined &&
        current.length + 1 + next.length <= CHUNK_CHARS
      ) {
        current += ' '
        continue
      }
      flush()
      pendingSeparator += token
      continue
    }
    if (token.length > CHUNK_CHARS) {
      flush()
      let rest = token
      let first = true
      while (rest.length > CHUNK_CHARS) {
        let cut = CHUNK_CHARS
        if (isHighSurrogate(rest.charCodeAt(cut - 1)) && isLowSurrogate(rest.charCodeAt(cut))) {
          cut -= 1
        }
        chunks.push({ separator: first ? pendingSeparator : '', text: rest.slice(0, cut) })
        pendingSeparator = ''
        first = false
        rest = rest.slice(cut)
      }
      current = rest
      continue
    }
    if (current.length + token.length > CHUNK_CHARS) {
      flush()
    }
    current += token
  }
  flush()
  return { chunks, trailing: pendingSeparator }
}

export function batchChunks(chunks: readonly TranslationChunk[]): TranslationChunk[][] {
  const batches: TranslationChunk[][] = []
  let batch: TranslationChunk[] = []
  let chars = 0
  for (const chunk of chunks) {
    if (
      batch.length > 0 &&
      (batch.length >= MAX_BATCH_SEGMENTS || chars + chunk.text.length > CHUNK_CHARS)
    ) {
      batches.push(batch)
      batch = []
      chars = 0
    }
    batch.push(chunk)
    chars += chunk.text.length
  }
  if (batch.length > 0) {
    batches.push(batch)
  }
  return batches
}
