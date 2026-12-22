import { MAX_REASONING_TRANSLATION_CHARS } from '../../../shared/native-chat/reasoning-translation-limits'
import {
  translationCacheGet,
  translationCacheKey,
  translationCacheStore
} from './reasoning-translation-cache'
import {
  batchChunks,
  normalizeTargetLanguage,
  splitForTranslation
} from './reasoning-translation-text'

const BING_ENDPOINT = 'https://edge.microsoft.com/translate/translatetext'
const REQUEST_TIMEOUT_MS = 15_000
const TOTAL_TIMEOUT_MS = 60_000
const MAX_RESPONSE_BYTES = 512 * 1024
const MAX_TRANSLATED_CHUNK_CHARS = 12_000
const MAX_TRANSLATED_TEXT_CHARS = MAX_REASONING_TRANSLATION_CHARS * 2
const MAX_CONCURRENT_TRANSLATIONS = 2
const MAX_PENDING_TRANSLATIONS = 16
const inFlight = new Map<string, Promise<string>>()
const waiters: (() => void)[] = []
let activeTranslations = 0

type TranslationResult = { text: string }
type TranslationProvider = {
  id: string
  translate: (texts: string[], target: string, timeoutMs: number) => Promise<string[]>
}

async function readResponseJson(response: Response): Promise<unknown> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel().catch(() => {})
    throw new Error('translation response is too large')
  }
  const reader = response.body?.getReader()
  if (!reader) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_RESPONSE_BYTES) {
      throw new Error('translation response is too large')
    }
    return JSON.parse(text)
  }
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value || value.byteLength === 0) {
        continue
      }
      bytes += value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error('translation response is too large')
      }
      chunks.push(value)
    }
  } finally {
    try {
      reader.releaseLock()
    } catch {
      // The stream is already released or cancelled.
    }
  }
  try {
    return JSON.parse(
      Buffer.concat(
        chunks.map((chunk) => Buffer.from(chunk)),
        bytes
      ).toString('utf8')
    )
  } catch {
    throw new Error('translation response is not valid JSON')
  }
}

async function requestText(url: URL, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: 'error'
    })
    if (!response.ok) {
      await response.body?.cancel().catch(() => {})
      throw new Error(`translation request failed with HTTP ${response.status}`)
    }
    return await readResponseJson(response)
  } finally {
    clearTimeout(timer)
  }
}

async function translateWithBing(
  texts: string[],
  target: string,
  timeoutMs: number
): Promise<string[]> {
  const url = new URL(BING_ENDPOINT)
  url.searchParams.set('to', target)
  url.searchParams.set('isEnterpriseClient', 'false')
  const payload = await requestText(
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(texts)
    },
    timeoutMs
  )
  if (!Array.isArray(payload) || payload.length !== texts.length) {
    throw new Error('Bing returned an invalid translation response')
  }
  return payload.map((entry) => {
    const first = entry as { translations?: unknown } | null | undefined
    const translations = Array.isArray(first?.translations) ? first.translations : []
    const translated = (translations[0] as { text?: unknown } | undefined)?.text
    if (
      typeof translated !== 'string' ||
      !translated.trim() ||
      translated.length > MAX_TRANSLATED_CHUNK_CHARS
    ) {
      throw new Error('Bing returned an invalid translation response')
    }
    return translated
  })
}

const TRANSLATION_PROVIDERS: readonly TranslationProvider[] = [
  { id: 'bing', translate: translateWithBing }
]

async function translateBatch(
  texts: string[],
  target: string,
  timeoutMs: number
): Promise<string[]> {
  let lastError: unknown
  for (const provider of TRANSLATION_PROVIDERS) {
    try {
      const result = await provider.translate(texts, target, timeoutMs)
      if (result.length === texts.length) {
        return result
      }
      lastError = new Error('Translation provider returned an incomplete batch')
    } catch (error) {
      lastError = error
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Translation failed')
}

async function translateFresh(text: string, target: string): Promise<string> {
  const { chunks, trailing } = splitForTranslation(text)
  const deadline = Date.now() + TOTAL_TIMEOUT_MS
  let translated = ''
  for (const batch of batchChunks(chunks)) {
    const timeoutMs = Math.min(REQUEST_TIMEOUT_MS, deadline - Date.now())
    if (timeoutMs <= 0) {
      throw new Error('Translation timed out')
    }
    const pieces = await translateBatch(
      batch.map((chunk) => chunk.text),
      target,
      timeoutMs
    )
    for (let index = 0; index < batch.length; index += 1) {
      translated += batch[index]!.separator
      translated += pieces[index]!
      if (translated.length > MAX_TRANSLATED_TEXT_CHARS) {
        throw new Error('Translated text is too long')
      }
    }
  }
  translated += trailing
  if (translated.length > MAX_TRANSLATED_TEXT_CHARS) {
    throw new Error('Translated text is too long')
  }
  return translated
}

async function withTranslationSlot<T>(task: () => Promise<T>): Promise<T> {
  while (activeTranslations >= MAX_CONCURRENT_TRANSLATIONS) {
    if (waiters.length >= MAX_PENDING_TRANSLATIONS) {
      throw new Error('Too many concurrent translation requests')
    }
    await new Promise<void>((resolve) => waiters.push(resolve))
  }
  activeTranslations += 1
  try {
    return await task()
  } finally {
    activeTranslations -= 1
    waiters.shift()?.()
  }
}

export async function translateReasoningText(args: unknown): Promise<TranslationResult> {
  if (!args || typeof args !== 'object') {
    throw new Error('Invalid translation request')
  }
  const { text, targetLanguage } = args as { text?: unknown; targetLanguage?: unknown }
  if (typeof text !== 'string') {
    throw new Error('Invalid translation request')
  }
  const source = text.trim()
  if (!source) {
    return { text: '' }
  }
  if (text.length > MAX_REASONING_TRANSLATION_CHARS) {
    throw new Error('Reasoning text is too long to translate')
  }
  const target = normalizeTargetLanguage(targetLanguage)
  const key = translationCacheKey(text, target)
  const cached = translationCacheGet(key)
  if (cached !== undefined) {
    return { text: cached }
  }
  const existing = inFlight.get(key)
  if (existing) {
    return { text: await existing }
  }
  const work = withTranslationSlot(() => translateFresh(text, target))
    .then((translated) => {
      translationCacheStore(key, translated)
      return translated
    })
    .finally(() => {
      inFlight.delete(key)
    })
  inFlight.set(key, work)
  return { text: await work }
}
