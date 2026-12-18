import { useEffect } from 'react'
import * as m from 'monaco-editor'
import { range, edit, description, kind, kinds } from './java-monaco-values'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import { useAppStore } from '@/store/index'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { getConnectionIdFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { javaPathKey } from '../../../../../shared/java-path'
import type { JavaResult } from '../../../../../shared/java-lsp'

const bindings = new WeakMap<m.editor.ITextModel, { count: number; dispose: () => void }>()
function attach(model: m.editor.ITextModel, file: string) {
  const api = window.api.app
  const java = api.java
  if (!java || !api.onJava) {
    throw new Error('Java unavailable')
  }
  const request = java
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let enabled = false
  const markers = (list: m.editor.IMarkerData[]) => {
    if (!model.isDisposed()) {
      m.editor.setModelMarkers(model, 'java-lsp', list)
    }
  }
  async function run(
    method: 'sync' | 'close' | 'completion' | 'signature' | 'hover' | 'fixes',
    pos = new m.Position(1, 1)
  ): Promise<JavaResult> {
    if (!enabled || model.isDisposed() || model.getValueLength() > 2000000) {
      return {}
    }
    const version = model.getVersionId()
    try {
      const result = await request({
        method,
        file,
        version,
        text: method === 'close' ? '' : model.getValue(),
        position: { line: pos.lineNumber - 1, character: pos.column - 1 }
      })
      return !disposed && enabled && !model.isDisposed() && version === model.getVersionId()
        ? result
        : {}
    } catch (e) {
      if (!disposed && enabled) {
        markers([
          {
            severity: m.MarkerSeverity.Warning,
            source: 'JDT LS',
            message: String(e),
            startLineNumber: 1,
            startColumn: 1,
            endLineNumber: 1,
            endColumn: 2
          }
        ])
      }
      return {}
    }
  }
  async function refresh() {
    enabled = false
    markers([])
    const { root } = await request({ method: 'status' })
    if (disposed || !root || !javaPathKey(file).startsWith(`${javaPathKey(root)}/`)) {
      return
    }
    enabled = true
    await run('sync')
  }
  const unsubscribe = api.onJava((event) => {
    if ('refresh' in event) {
      void refresh()
      return
    }
    if (
      !enabled ||
      javaPathKey(event.file) !== javaPathKey(file) ||
      (event.version !== undefined && event.version !== model.getVersionId())
    ) {
      return
    }
    markers(
      event.diagnostics.map((d) => {
        const r = range(d.range)
        return {
          startLineNumber: r.startLineNumber,
          startColumn: r.startColumn,
          endLineNumber: r.endLineNumber,
          endColumn: r.endColumn,
          source: 'Java',
          message: d.message,
          severity: [
            m.MarkerSeverity.Error,
            m.MarkerSeverity.Error,
            m.MarkerSeverity.Warning,
            m.MarkerSeverity.Info,
            m.MarkerSeverity.Hint
          ][d.severity ?? 1]
        }
      })
    )
  })
  const subs = [
    model.onDidChangeContent(() => {
      clearTimeout(timer)
      timer = setTimeout(() => void run('sync'), 180)
    }),
    m.languages.registerCompletionItemProvider('java', {
      triggerCharacters: ['.', '@'],
      async provideCompletionItems(current, pos, _, token) {
        if (current !== model || !enabled) {
          return
        }
        const { completions } = await run('completion', pos)
        if (!completions || token.isCancellationRequested) {
          return
        }
        const word = model.getWordUntilPosition(pos)
        return {
          incomplete: true,
          suggestions: completions.map((c) => {
            const e = c.textEdit
            return {
              label: c.label,
              kind: kind[c.kind ?? 1] ?? kinds.Text,
              detail: c.detail,
              documentation: description(c.documentation),
              filterText: c.filterText,
              sortText: c.kind === 15 ? `z${c.sortText ?? c.label}` : c.sortText,
              range: e
                ? range('range' in e ? e.range : e.insert)
                : new m.Range(pos.lineNumber, word.startColumn, pos.lineNumber, pos.column),
              insertText: e?.newText ?? c.insertText ?? c.label,
              insertTextRules:
                c.insertTextFormat === 2
                  ? m.languages.CompletionItemInsertTextRule.InsertAsSnippet
                  : undefined,
              additionalTextEdits: c.additionalTextEdits?.map(edit)
            }
          })
        }
      }
    }),
    m.languages.registerHoverProvider('java', {
      async provideHover(current, pos) {
        if (current !== model) {
          return
        }
        const { hover } = await run('hover', pos)
        if (!hover) {
          return
        }
        return {
          range: hover.range ? range(hover.range) : undefined,
          contents: [hover.contents]
            .flat()
            .map((v) => ({ value: description(v) ?? '', isTrusted: false }))
        }
      }
    }),
    m.languages.registerSignatureHelpProvider('java', {
      signatureHelpTriggerCharacters: ['(', ','],
      async provideSignatureHelp(current, pos) {
        if (current !== model) {
          return
        }
        const { signature: s } = await run('signature', pos)
        if (!s?.signatures.length) {
          return
        }
        return {
          dispose: () => undefined,
          value: {
            activeParameter: s.activeParameter ?? 0,
            activeSignature: s.activeSignature ?? 0,
            signatures: s.signatures.map((item) => ({
              label: item.label,
              documentation: description(item.documentation),
              parameters: (item.parameters ?? []).map((p) => ({
                label: p.label,
                documentation: description(p.documentation)
              }))
            }))
          }
        }
      }
    }),
    m.languages.registerCodeActionProvider('java', {
      async provideCodeActions(current, selection, ctx) {
        if (current !== model || !ctx.markers.some((d) => d.source === 'Java')) {
          return
        }
        const versionId = model.getVersionId()
        const { fixes } = await run('fixes', selection.getStartPosition())
        if (!fixes?.length) {
          return
        }
        return {
          dispose: () => undefined,
          actions: fixes.map((f) => ({
            title: f.title,
            kind: 'quickfix',
            edit: {
              edits: f.edits.map((e) => ({ resource: model.uri, versionId, textEdit: edit(e) }))
            }
          }))
        }
      }
    })
  ]
  void refresh()
  return () => {
    disposed = true
    clearTimeout(timer)
    unsubscribe()
    subs.forEach((s) => s.dispose())
    markers([])
    void run('close')
  }
}
export function useJava(
  editor: m.editor.IStandaloneCodeEditor | null,
  fileId: string,
  file: string,
  language: string,
  readOnly: boolean
) {
  useEffect(() => {
    if (!editor || readOnly || language !== 'java' || !window.api?.app?.java) {
      return
    }
    const state = useAppStore.getState()
    const tab = firstOpenFileById(state.openFiles, fileId)
    if (
      !tab ||
      javaPathKey(tab.filePath) !== javaPathKey(file) ||
      getRuntimeTargetForFileOwner(state, tab.worktreeId, tab.runtimeEnvironmentId)?.kind !==
        'local' ||
      getConnectionIdFromState(state, tab.worktreeId) !== null
    ) {
      return
    }
    function bind(model: m.editor.ITextModel | null) {
      if (!model || javaPathKey(model.uri.path) !== javaPathKey(file)) {
        return
      }
      const b = bindings.get(model) ?? { count: 0, dispose: attach(model, file) }
      b.count++
      bindings.set(model, b)
      return () => {
        if (--b.count === 0) {
          bindings.delete(model)
          b.dispose()
        }
      }
    }
    let release = bind(editor.getModel())
    const sub = editor.onDidChangeModel(() => {
      release?.()
      release = bind(editor.getModel())
    })
    return () => {
      sub.dispose()
      release?.()
    }
  }, [editor, fileId, file, language, readOnly])
}
