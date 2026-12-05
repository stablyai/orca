import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import type { ThemeRegistrationRaw } from 'shiki/core'
import { SYNTAX_FONT_STYLE } from '../../../lib/syntax-highlighting/syntax-highlighter'
import {
  EDITOR_TEXTMATE_CHARACTER_LIMIT,
  EDITOR_TEXTMATE_LINE_LIMIT,
  type EditorTextMateLanguage,
  type EditorTextMateRange,
  type EditorTextMateReply,
  type EditorTextMateRequest
} from './editor-textmate-protocol'

function editorGrammar(filePath: string, language: string): EditorTextMateLanguage | undefined {
  if (language === 'javascript') {
    return filePath.toLowerCase().endsWith('.jsx') ? 'jsx' : 'javascript'
  }
  if (language === 'typescript') {
    return filePath.toLowerCase().endsWith('.tsx') ? 'tsx' : 'typescript'
  }
  return undefined
}

function createDecorationStyles(document: Document) {
  const style = document.createElement('style')
  document.head.append(style)
  const entries = new Map<string, string>()
  let flushedSize = 0
  const { italic, bold, underline, strikethrough } = SYNTAX_FONT_STYLE

  function className({ foreground, fontStyle }: EditorTextMateRange): string | undefined {
    if (
      !/^#[a-f0-9]{6}$/i.test(foreground) ||
      !Number.isInteger(fontStyle) ||
      fontStyle < 0 ||
      fontStyle > 15
    ) {
      return undefined
    }
    const name = `editor-textmate-${foreground.slice(1).toLowerCase()}-${fontStyle}`
    if (!entries.has(name)) {
      const decoration = [
        fontStyle & underline ? 'underline' : '',
        fontStyle & strikethrough ? 'line-through' : ''
      ]
        .filter(Boolean)
        .join(' ')
      entries.set(
        name,
        `.monaco-editor .${name} { color: ${foreground} !important; font-style: ${fontStyle & italic ? 'italic' : 'normal'} !important; font-weight: ${fontStyle & bold ? 'bold' : 'inherit'} !important; text-decoration-line: ${decoration || 'none'} !important; }`
      )
    }
    return name
  }
  return {
    className,
    flush: () => {
      if (flushedSize !== entries.size) {
        style.textContent = [...entries.values()].join('\n')
        flushedSize = entries.size
      }
    },
    dispose: () => style.remove()
  }
}

function applyTextMateHighlighting(
  target: editor.IStandaloneCodeEditor,
  node: HTMLElement,
  language: EditorTextMateLanguage,
  theme: ThemeRegistrationRaw
): () => void {
  const decorations = target.createDecorationsCollection()
  const styles = createDecorationStyles(node.ownerDocument)
  let worker: Worker | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let request: { id: number; model: editor.ITextModel; version: number } | undefined
  let nextId = 0

  function releaseWorker(): void {
    clearTimeout(deadline)
    worker?.terminate()
    worker = undefined
    request = undefined
    decorations.clear()
  }

  function send(message: EditorTextMateRequest): void {
    worker?.postMessage(message)
  }

  function update(): void {
    if (request) {
      return
    }
    const model = target.getModel()
    if (
      !model ||
      model.getValueLength() > EDITOR_TEXTMATE_CHARACTER_LIMIT ||
      model.getLineCount() > EDITOR_TEXTMATE_LINE_LIMIT
    ) {
      decorations.clear()
      return
    }
    try {
      if (!worker) {
        worker = new Worker(new URL('./editor-textmate.worker.ts', import.meta.url), {
          type: 'module'
        })
        worker.onerror = releaseWorker
        worker.onmessage = apply
        send({ type: 'init', language, theme })
      }
      request = { id: ++nextId, model, version: model.getVersionId() }
      deadline = setTimeout(releaseWorker, 10_000)
      send({ type: 'tokenize', id: request.id, text: model.getValue() })
    } catch {
      releaseWorker()
    }
  }

  function schedule(): void {
    clearTimeout(timer)
    timer = setTimeout(update, 80)
  }

  function apply({ data }: MessageEvent<EditorTextMateReply>): void {
    if (data.id !== request?.id) {
      return
    }
    const { model, version } = request
    request = undefined
    clearTimeout(deadline)
    if (target.getModel() !== model || model.getVersionId() !== version) {
      schedule()
      return
    }
    if ('failed' in data) {
      releaseWorker()
      return
    }
    const next = data.ranges.flatMap((range) => {
      const name = styles.className(range)
      return name
        ? [
            {
              range: {
                startLineNumber: range.line,
                endLineNumber: range.line,
                startColumn: range.start,
                endColumn: range.end
              },
              options: { inlineClassName: name }
            }
          ]
        : []
    })
    styles.flush()
    decorations.set(next)
  }

  const content = target.onDidChangeModelContent(schedule)
  const model = target.onDidChangeModel(() => {
    decorations.clear()
    schedule()
  })
  schedule()
  return () => {
    clearTimeout(timer)
    content.dispose()
    model.dispose()
    releaseWorker()
    styles.dispose()
  }
}

export function useEditorTextMateHighlighting(
  target: editor.IStandaloneCodeEditor | null,
  filePath: string,
  language: string,
  theme: ThemeRegistrationRaw | undefined
): void {
  const grammar = editorGrammar(filePath, language)
  useEffect(() => {
    const node = target?.getDomNode()
    return target && node && grammar && theme
      ? applyTextMateHighlighting(target, node, grammar, theme)
      : undefined
  }, [target, grammar, theme])
}
