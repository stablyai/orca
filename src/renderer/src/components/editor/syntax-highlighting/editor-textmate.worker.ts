import type { ThemeRegistrationRaw } from 'shiki/core'
import {
  COLD_GRAMMAR_LINE_ATTEMPTS,
  createTextMateCore,
  tokenizeLineWithinLimits
} from '../../../lib/syntax-highlighting/textmate-core'
import {
  EDITOR_TEXTMATE_CHARACTER_LIMIT,
  EDITOR_TEXTMATE_LINE_LIMIT,
  type EditorTextMateLanguage,
  type EditorTextMateRange,
  type EditorTextMateReply,
  type EditorTextMateRequest
} from './editor-textmate-protocol'

const MAX_DECORATIONS = 20_000

const grammars = {
  javascript: () => import('shiki/langs/javascript.mjs'),
  jsx: () => import('shiki/langs/jsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  tsx: () => import('shiki/langs/tsx.mjs')
}

async function createTokenizer(language: EditorTextMateLanguage, theme: ThemeRegistrationRaw) {
  const [{ core, textmate }, { default: registrations }] = await Promise.all([
    createTextMateCore([theme]),
    grammars[language]()
  ])
  await core.loadLanguage(...registrations)
  const grammar = core.getLanguage(language)
  const { colorMap } = core.setTheme(theme)
  const { getForeground, getFontStyle } = textmate.EncodedTokenMetadata
  let warm = false

  return (source: string): EditorTextMateRange[] => {
    if (source.length > EDITOR_TEXTMATE_CHARACTER_LIMIT) {
      return []
    }
    const lines = source.split(/\r\n|\r|\n/)
    if (lines.length > EDITOR_TEXTMATE_LINE_LIMIT) {
      return []
    }
    let stack = textmate.INITIAL
    const ranges: EditorTextMateRange[] = []
    for (const [index, line] of lines.entries()) {
      const result = tokenizeLineWithinLimits(
        line,
        (text, timeLimitMs) => grammar.tokenizeLine2(text, stack, timeLimitMs),
        warm ? undefined : COLD_GRAMMAR_LINE_ATTEMPTS
      )
      if (!result) {
        break
      }
      warm = true
      stack = result.ruleStack
      const { tokens } = result
      for (let i = 0; i < tokens.length; i += 2) {
        const start = tokens[i]
        const end = tokens[i + 2] ?? line.length
        const metadata = tokens[i + 1]
        const foreground = colorMap[getForeground(metadata)]
        if (end > start && foreground) {
          if (ranges.length === MAX_DECORATIONS) {
            return []
          }
          ranges.push({
            line: index + 1,
            start: start + 1,
            end: end + 1,
            foreground,
            fontStyle: Math.max(0, getFontStyle(metadata))
          })
        }
      }
    }
    return ranges
  }
}

let tokenize: Promise<Awaited<ReturnType<typeof createTokenizer>> | undefined> | undefined

function reply(message: EditorTextMateReply): void {
  self.postMessage(message)
}

self.onmessage = ({ data }: MessageEvent<EditorTextMateRequest>) => {
  if (data.type === 'init') {
    tokenize = createTokenizer(data.language, data.theme).catch(() => undefined)
    return
  }
  void Promise.resolve(tokenize)
    .then((render) => {
      if (!render) {
        reply({ id: data.id, failed: true })
        return
      }
      reply({ id: data.id, ranges: render(data.text) })
    })
    .catch(() => reply({ id: data.id, failed: true }))
}
