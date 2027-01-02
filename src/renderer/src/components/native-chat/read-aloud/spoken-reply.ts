import type { ReadAloudLanguage } from '#shared/speech/speech-types'
import { hasImpossibleLeadingDate } from '#shared/validation/calendar-date'
import { drawnReplyText, type DrawnText } from './drawn-reply-text'

// Balanced brackets belong to the address ("/wiki/Python_(language)", "/users/[id]").
const URL = /\b(?:https?:\/\/|www\.)(?:\([^\s()]*\)|\[[^\s[\]]*\]|[^\s)\]>])*(?<![.,;:!?])/gi
const UUID_OR_COMMIT =
  /\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|\b(?=[a-f]*\d)(?=\d*[a-f])[\da-f]{7,40}\b/gi
// Not paths: "and/or", "TypeScript/Node.js", ".png/.jpg" and routes ("/users/:id"). A path has a root, or starts in lowercase and names a file.
const FILE_PATH =
  /^(?!\W*(?:\.\w+\/)+\.\w+\W*$|\S*\/[:{])[("'[]*(?:(?:~|\.{1,2})?[\\/]|[A-Za-z]:\\|[a-z@.]\S*[\\/][^\s\\/]*\.[a-z]\w*(?!\w))/
// "total.ts:12", but not a port ("db.example.com:5432").
const LINE_REFERENCE =
  /(\.(?!(?:com|org|net|io|dev|local|internal|cloud)\b)[a-z]\w*)(?::|#L)(\d+)(?::\d+|-L?\d+)?/gi
const ISO_DATE =
  /\b(\d{4}-\d\d-\d\d)(?:T(\d\d:\d\d)(?::\d\d(?:\.\d+)?)?(Z|[+-]\d\d:?\d\d)?)?(?![\w-])/g

type SpokenLanguage = {
  locale: string
  /** What the voice skips or misreads, in words. */
  symbols: [symbol: RegExp, words: string][]
}

const ENGLISH_SYMBOLS: SpokenLanguage['symbols'] = [
  [LINE_REFERENCE, '$1 line $2'],
  [/☑/g, 'done: '],
  [/☐/g, 'to do: '],
  [/[❌✖✗✘]/gu, 'Cross mark, '],
  [/⚠(?!\uFE0F?\s*(?:warning|caution)\b)/gi, 'Warning, '],
  [/(?<![^\s/('"“])\.(?=[a-z])/gi, 'dot '],
  [/(?<![\w.)%-])[-−](?=[$€£]?\d)/g, 'minus '],
  [/\bC#/g, 'C sharp '],
  [/\bC\+\+/g, 'C plus plus '],
  [/(?<![\w)+])\+(?=[$€£]?\d)|(?<=\b(?:UTC|GMT))\+|(?<=\S )\+(?= \S)/g, ' plus '],
  [/(?<=\d(?:%|[KMG]?B?))\+(?![\w+])/gi, ' plus'],
  [/(?<!\w)~(?=[$€£]?\d)|≈/g, ' about '],
  [/±/g, ' plus or minus '],
  [/×|(?<=\d ?)\*(?= ?[\w(])|(?<=[\w)] ?)\*(?= ?\d)/g, ' times '],
  [/(?<=[\w)])\^(?=[\w(])/g, ' to the '],
  [/>=|≥/g, ' at least '],
  [/<=|≤/g, ' at most '],
  [/!==?|≠/g, ' is not '],
  [/===?|(?<=\s)=(?=\s)/g, ' equals '],
  [/<(?=\s?[$€£]?\d)/g, ' under '],
  [/>(?=\s?[$€£]?\d)/g, ' over '],
  [/(?<!\S)<(?!\S)/g, ' less than '],
  [/(?<!\S)>(?!\S)/g, ' greater than '],
  [/\|\|/g, ' or '],
  // The voice runs "42/45" together and garbles "2/3".
  [/(?<=\d)\s*\/\s*(?=\d)/g, ' slash '],
  [/(?<=\d\S{0,12}(?: [a-z]{1,12})?)\/s\b/gi, ' per second'],
  [
    /(?<=\d\S{0,12}(?: [a-z]{1,12})?)\/(?=(?:sec|min|minute|h|hr|hour|day|week|month|mo|year|yr|user|seat|request|M|K)\b)|(?<=[$€£][\d.,]+)\/(?=[a-z])/gi,
    ' per '
  ]
]
const UNSPOKEN =
  /[^\p{L}\p{M}\p{N}\s.,;:!?'’%()$€£&–-]|[\uFE0F\u20E3]|(?<![\p{L}\p{N}%])-|-(?![\p{L}\p{N}$€£])/gu

const SPOKEN: Record<ReadAloudLanguage, SpokenLanguage> = {
  en: { locale: 'en-US', symbols: ENGLISH_SYMBOLS }
}

// Languages without a voice are here to be recognized, not misread.
const COMMON_WORDS = {
  en: 'the a and is of to that with for this was are it in on you be have has not but all can or if we from as do no added fixed removed updated changes',
  pt: 'o os a as e de do da dos das em no na nos nas um uma que não com para por se é são foi mais você ao ou já só está isso mas agora também corrigi removi adicionei ajustei atualizei erro',
  de: 'der die das und ist zu mit für den von nicht ein eine sie ich auf im aber jetzt alle',
  es: 'el la los las de del y en un una que con para por se es son fue más al lo su ya está pero ahora también todo',
  fr: 'le la les de du des et en un une que ne pas avec pour par est sont vous au ou mais maintenant tous',
  it: 'il la lo gli le di del della e in un una che non con si è sono al ma ora tutti anche',
  tr: 've bir bu için ile de da değil olarak var ama çok daha',
  id: 'dan yang di untuk dengan tidak ini itu ada pada dari saya anda sudah telah akan semua',
  nl: 'de het een en van is dat niet voor met op zijn ik je maar ook nu alle',
  sv: 'och att det som på är av för inte en ett jag har med men nu alla',
  el: 'και το τα η ο οι να είναι του της με για από που δεν στο στη όλα'
}

/** The words of a reply worth hearing; null when there are none in a language with a voice. */
export function spokenReply(
  markdown: string
): { language: ReadAloudLanguage; text: string } | null {
  const blocks = drawnReplyText(markdown)
  const prose = blocks.map((block) =>
    block.map(({ text, isCode }) => (isCode ? ' ' : text)).join('')
  )
  // Quoted words can be in another language.
  const language = replyLanguage(
    prose
      .join('\n')
      .replace(URL, '')
      .replace(/"[^"\n]*"|“[^”\n]*”/g, ' ')
  )
  if (!language) {
    return null
  }
  const text = blocks
    .map((block) => spokenBlock(block, SPOKEN[language]))
    .filter((block) => /[\p{L}\p{N}]/u.test(block.replace(/^\d+:$/, '')))
    // The engine joins lines and breathes only at punctuation.
    .map((block) => (/[.!?:;,]$/.test(block) ? block : `${block}.`))
    .join(' ')
  return text ? { language, text } : null
}

// Between code and the text it touches: `.ts`/`.tsx` are two names, not a path.
const SEAM = '\u2060'

function spokenBlock(block: DrawnText[], language: SpokenLanguage): string {
  const drawn = block
    .map(({ text, isCode }, index) =>
      index > 0 && isCode !== block[index - 1].isCode ? SEAM + text : text
    )
    .join('')
  const words = spokenWords(withoutAddresses(drawn), language)
    // Rows such as "Tests: 42 passed" and "Lint: clean" are separate results; a wrapped sentence goes on.
    .replace(/(?<=[\p{L}\p{N}%)])\s*\n\s*(?=[\p{Lu}\p{N}])/gu, ', ')
  return tidy(words)
}

/** Drops links' addresses and ids, and leaves a file path's last part. */
function withoutAddresses(text: string): string {
  return (
    text
      .replace(URL, '')
      .replace(UUID_OR_COMMIT, '')
      // After a verb it is a route, whose every part matters.
      .replace(/(\u2060?\b(?:GET|POST|PUT|PATCH|DELETE) )?\S+/g, (words, verb?: string) =>
        verb ? words.replaceAll(SEAM, '') : words.split(SEAM).map(withoutFolders).join('')
      )
  )
}

function withoutFolders(word: string, index: number, touching: string[]): string {
  // "`12`/15" and "`client`/server" are not rooted paths.
  const divides = /^[\\/]/.test(word) && /[\p{L}\p{N}]$/u.test(touching[index - 1] ?? '')
  if (divides || !FILE_PATH.test(word)) {
    return word
  }
  const path = /^.*[\p{L}\p{N}\\/]/u.exec(word)?.[0] ?? word
  return (path.split(/[\\/]/).findLast(Boolean) ?? path) + word.slice(path.length)
}

function spokenWords(text: string, { locale, symbols }: SpokenLanguage): string {
  let words = text
    .replace(ISO_DATE, (_match, date: string, time?: string, zone?: string) =>
      [spokenDate(date, locale), time, zone === 'Z' ? 'UTC' : zone].filter(Boolean).join(' ')
    )
    .replace(/(?<=\d)\s+[–-]\s+(?=\d)/g, '-')
    // The last two are menu paths ("Settings > Voice", "Settings > API keys").
    .replace(
      /\s*(?:[—→⇒]|[-=]>)\s*|\s+[–-]\s+|\s+>\s+(?=\p{Lu}\p{Ll})|(?=\s)(?<=\p{Lu}\p{Ll}+)\s+>\s+(?=\p{Lu})/gu,
      ', '
    )
  for (const [symbol, replacement] of symbols) {
    words = words.replace(symbol, replacement)
  }
  return words.replace(UNSPOKEN, ' ')
}

function spokenDate(date: string, locale: string): string {
  return hasImpossibleLeadingDate(date)
    ? date
    : new Date(date).toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'UTC' })
}

function tidy(text: string): string {
  return text
    .replace(/\(\s*\)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/ (?=[.,;:!?)]+(?:\s|$))|(?<=\() /g, '')
    .replace(/^,|,(?=,)/g, '')
    .trim()
}

function hasVoice(language: string): language is ReadAloudLanguage {
  return Object.hasOwn(SPOKEN, language)
}

// Latin letters beyond a-z.
const ACCENTED = /[^\P{Script=Latin}a-z]/u

/** Judged by common words; English when there are none ("Done."). Null without a voice for it. */
function replyLanguage(prose: string): ReadAloudLanguage | null {
  // macOS, docs.example.com and 1.5em say nothing about the language.
  const words = Array.from(
    prose.matchAll(/(?<![^\s("'“‘¿¡[])\p{L}\p{Ll}*(?=[.,;:!?)"'”’\]]*(?:\s|$))/gu),
    ([word]) => word.toLowerCase()
  )
  // Greek letters are also units and symbols (40 μs), so Greek is told by its words.
  const otherAlphabets = prose.replace(/[\p{Script=Latin}\p{Script=Greek}\P{L}]/gu, '').length
  if (otherAlphabets > words.join('').length / 10) {
    return null
  }
  let best = { language: 'en', count: 0 }
  for (const [language, list] of Object.entries(COMMON_WORDS)) {
    const known = new Set(list.split(' '))
    const count = words.filter(
      (word) => known.has(word) || (language !== 'en' && ACCENTED.test(word))
    ).length
    if (count > best.count) {
      best = { language, count }
    }
  }
  return hasVoice(best.language) ? best.language : null
}
