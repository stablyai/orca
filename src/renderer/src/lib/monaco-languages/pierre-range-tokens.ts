import type * as Monaco from 'monaco-editor'
import type { LiveTokenizer } from '@pierre/highlights/core'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { PIERRE_TOKEN_PREFIX } from '../editor/appearance/plugin-monaco-token-rules'
import { PIERRE_TOKEN_TO_SCOPE, ensurePierreThemes } from './markdown-monaco-theme-rules'
import {
  forEachPierreToken,
  loadPierreRuntime,
  MAX_TOKENIZED_LINE_LENGTH,
  MINIMAL_THEME
} from './pierre-token-provider'
import {
  PLUGIN_GRAMMAR_MODEL_CHARACTER_LIMIT,
  PLUGIN_GRAMMAR_MODEL_LINE_LIMIT
} from './plugin-grammar-protocol'

type Model = Monaco.editor.ITextModel
type Session = { lang: string; tokenizer: LiveTokenizer; events: Monaco.IDisposable[] }
const sessions = new BoundedMap<Model, Session>({ maxEntries: 8, onEvict: disposeSession })

const scopes = new Map(PIERRE_TOKEN_TO_SCOPE)
scopes.set('keyword.import', 'keyword.control.import')
scopes.set('tag.component.jsx', 'entity.name.tag.component')
scopes.set('property', 'variable.other.property')
scopes.set('variable', 'variable.other.readwrite')
scopes.set('boolean', 'constant.language.boolean')
scopes.set('type.builtin', 'support.type.primitive')

const specialScopes = new Map([
  ['export', 'keyword.control.export'],
  ['from', 'keyword.control.from'],
  ['as', 'keyword.control.as'],
  ['default', 'keyword.control.default'],
  ['satisfies', 'keyword.control.satisfies'],
  ['function', 'storage.type.function'],
  ['class', 'storage.type.class'],
  ['type', 'storage.type.type'],
  ['enum', 'storage.type.enum'],
  ['interface', 'storage.type.interface'],
  ['namespace', 'storage.type.namespace'],
  ['=>', 'storage.type.function.arrow']
])
for (const [group, words] of Object.entries({
  flow: ['return', 'break', 'continue', 'yield', 'await'],
  conditional: ['if', 'else'],
  loop: ['for', 'do', 'while'],
  switch: ['switch', 'case'],
  trycatch: ['try', 'catch', 'finally', 'throw']
})) {
  for (const word of words) {
    specialScopes.set(word, `keyword.control.${group}`)
  }
}

const allScopes = new Set([...scopes.values(), ...specialScopes.values()])
export const PIERRE_RANGE_TOKEN_TYPES = [...allScopes].flatMap((scope) =>
  ['ts', 'tsx', 'js', 'jsx', 'html'].map((ext) => `${PIERRE_TOKEN_PREFIX}${scope}.${ext}`)
)

function disposeSession(session: Session): void {
  session.events.forEach((event) => event.dispose())
  session.tokenizer.dispose()
}

function close(model: Model): void {
  const session = sessions.peek(model)
  if (session) {
    sessions.delete(model)
    disposeSession(session)
  }
}

function withinLimit(model: Model): boolean {
  return (
    model.getValueLength() <= PLUGIN_GRAMMAR_MODEL_CHARACTER_LIMIT &&
    model.getLineCount() <= PLUGIN_GRAMMAR_MODEL_LINE_LIMIT
  )
}

function acquire(model: Model, lang: string, Tokenizer: typeof LiveTokenizer): LiveTokenizer {
  const existing = sessions.get(model)
  if (existing?.lang === lang) {
    return existing.tokenizer
  }
  close(model)

  // Keep edits cheap. Only flush as far as the requested viewport, including multiline state above it.
  const deferred = { renderRange: [0, 0] } as const
  const tokenizer = new Tokenizer({
    code: model.getValue(),
    lang,
    theme: MINIMAL_THEME,
    tokenizeMaxLineLength: MAX_TOKENIZED_LINE_LENGTH,
    ...deferred
  })
  const events = [
    model.onWillDispose(() => close(model)),
    model.onDidChangeLanguage(() => close(model)),
    model.onDidChangeContent((event) => {
      if (event.isFlush || event.isEolChange || !withinLimit(model)) {
        close(model)
        return
      }
      try {
        tokenizer.applyEdits(
          event.changes.map(({ range, text }) => ({
            range: {
              start: { line: range.startLineNumber - 1, character: range.startColumn - 1 },
              end: { line: range.endLineNumber - 1, character: range.endColumn - 1 }
            },
            newText: text
          })),
          deferred
        )
        tokenizer.pause()
      } catch {
        close(model)
      }
    })
  ]
  sessions.set(model, { lang, tokenizer, events })
  return tokenizer
}

function syntaxExtension(language: string, path: string): string | null {
  switch (language) {
    case 'typescript':
      return /\.tsx$/i.test(path) ? 'tsx' : 'ts'
    case 'javascript':
      return /\.jsx$/i.test(path) ? 'jsx' : 'js'
    case 'html':
      return /\.component\.html$/i.test(path) ? 'html' : null
    default:
      return null
  }
}

export async function pierreRangeTokens(
  monaco: Pick<typeof Monaco, 'editor'>,
  model: Model,
  path: string,
  range: Monaco.Range,
  token: Monaco.CancellationToken,
  legend: ReadonlyMap<string, number>
): Promise<Uint32Array | null> {
  const ext = syntaxExtension(model.getLanguageId(), path)
  if (!ext || !withinLimit(model)) {
    return null
  }

  try {
    const [runtime] = await Promise.all([loadPierreRuntime(), ensurePierreThemes(monaco)])
    if (token.isCancellationRequested || model.isDisposed()) {
      return null
    }
    const tokenizer = acquire(model, ext === 'html' ? 'angular-html' : ext, runtime.LiveTokenizer)
    tokenizer.flush(range.endLineNumber)
    tokenizer.pause()
    const data: number[] = []
    for (let line = range.startLineNumber - 1; line < range.endLineNumber; line++) {
      if (model.getLineLength(line + 1) >= MAX_TOKENIZED_LINE_LENGTH) {
        continue
      }
      const text = model.getLineContent(line + 1)
      const add = (scope: string, start: number, length: number): void => {
        const index = legend.get(`${PIERRE_TOKEN_PREFIX}${scope}.${ext}`)
        if (index !== undefined) {
          data.push(line, start, length, index)
        }
      }
      forEachPierreToken(tokenizer, line, runtime.tokenNames, (start, end, name) => {
        const scope = scopes.get(name)
        if (!scope) {
          return
        }
        if (name.startsWith('keyword') || name === 'operator') {
          // Pierre can merge adjacent keywords or operators with different TextMate scopes.
          for (const word of text.slice(start, end).matchAll(/=>|[^\s=]+|=/g)) {
            add(specialScopes.get(word[0]) ?? scope, start + word.index, word[0].length)
          }
        } else {
          const run = text.slice(start, end)
          const value = run.trim()
          if (value) {
            add(scope, start + run.indexOf(value), value.length)
          }
        }
      })
    }
    return new Uint32Array(data)
  } catch {
    // Monaco's lexical colors stay available even if the WASM chunk fails.
    close(model)
    return null
  }
}
