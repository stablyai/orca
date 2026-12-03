import { useEffect } from 'react'
import type { editor } from 'monaco-editor'

export type CodepenVariant = 'original' | 'italics'
type Span = { start: number; end: number; color: string; font: number }
type Reply = { id: number; spans?: Span[]; error?: string }

type CodepenBundle = {
  languages: {
    files: Record<string, string>
    suffixes: [string, string][]
    languages: string[]
    maximumDocumentLength: number
  }
  createWorker: () => Worker
}

// The bundle is generated only for builds that opt into CodePen syntax.
const bundle = import.meta.glob<CodepenBundle>('./generated/bundle.ts', {
  eager: true,
  import: 'default'
})['./generated/bundle.ts']
const filenames = new Map(Object.entries(bundle?.languages.files ?? {}))
const suffixes = new Map(bundle?.languages.suffixes)
const languageIds = new Set(bundle?.languages.languages)
const monacoAliases = new Map([
  ['shell', 'shellscript'],
  ['hbs', 'handlebars'],
  ['pug', 'jade']
])

export function codepenLanguage(filePath: string, language: string): string | undefined {
  if (!bundle) {
    return undefined
  }
  const name = filePath.split(/[\\/]/).at(-1)?.toLowerCase() ?? ''
  if (name.startsWith('.env.') && language === 'dotenv') {
    return 'dotenv'
  }
  if (/^(?:docker-)?compose(?:\.[^.]+)?\.ya?ml$/.test(name)) {
    return 'dockercompose'
  }
  const exact = filenames.get(name)
  if (exact) {
    return exact
  }
  for (let dot = name.indexOf('.'); dot >= 0; dot = name.indexOf('.', dot + 1)) {
    const found = suffixes.get(name.slice(dot))
    if (found) {
      return found
    }
  }
  const candidate = monacoAliases.get(language) ?? language
  return languageIds.has(candidate) ? candidate : undefined
}

function highlightCodepenSyntax(
  target: editor.IStandaloneCodeEditor,
  language: string,
  variant: CodepenVariant,
  runtime: CodepenBundle
): () => void {
  const {
    createWorker,
    languages: { maximumDocumentLength }
  } = runtime
  const decorations = target.createDecorationsCollection()
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let settled: { model: editor.ITextModel; version: number } | undefined
  let request: { id: number; model: editor.ITextModel; version: number } | undefined
  let sequence = 0

  const resetWorker = (): void => {
    worker?.terminate()
    worker = undefined
    request = undefined
    decorations.clear()
  }

  const update = (): void => {
    timer = undefined
    if (request) {
      return
    }
    const model = target.getModel()
    if (!model || model.getValueLength() > maximumDocumentLength) {
      decorations.clear()
      return
    }
    const version = model.getVersionId()
    if (settled?.model === model && settled.version === version) {
      return
    }
    if (!worker) {
      worker = createWorker()
      worker.onmessage = apply
      worker.onerror = () => {
        clearTimeout(deadline)
        resetWorker()
      }
    }
    request = { id: ++sequence, model, version }
    deadline = setTimeout(resetWorker, 10_000)
    worker.postMessage({ id: request.id, source: model.getValue(), language, variant })
  }

  const schedule = (): void => {
    clearTimeout(timer)
    timer = setTimeout(update, 80)
  }

  const apply = ({ data }: MessageEvent<Reply>): void => {
    if (!request || data.id !== request.id) {
      return
    }
    const { model, version } = request
    request = undefined
    clearTimeout(deadline)
    if (target.getModel() !== model || model.getVersionId() !== version) {
      schedule()
      return
    }
    if (data.error) {
      resetWorker()
      return
    }
    settled = { model, version }
    decorations.set(
      (data.spans ?? []).map(({ start, end, color, font }) => {
        const first = model.getPositionAt(start)
        const last = model.getPositionAt(end)
        return {
          range: {
            startLineNumber: first.lineNumber,
            startColumn: first.column,
            endLineNumber: last.lineNumber,
            endColumn: last.column
          },
          options: { inlineClassName: `codepen-color-${color} codepen-font-${font}` }
        }
      })
    )
  }
  const content = target.onDidChangeModelContent(schedule)
  const models = target.onDidChangeModel(() => {
    decorations.clear()
    schedule()
  })
  update()

  return () => {
    clearTimeout(timer)
    clearTimeout(deadline)
    content.dispose()
    models.dispose()
    resetWorker()
  }
}

export function useCodepenSyntax(
  target: editor.IStandaloneCodeEditor | null,
  language: string | undefined,
  variant: CodepenVariant | undefined
): void {
  useEffect(() => {
    if (!target || !language || !variant || !bundle) {
      return
    }
    return highlightCodepenSyntax(target, language, variant, bundle)
  }, [target, language, variant])
}
