import { translate } from '@/i18n/i18n'
import * as m from 'monaco-editor'
import { range, edit, description, kind, kinds } from './java-monaco-values'
import { javaPathKey } from '#shared/java-path'
import type { JavaResult } from '#shared/java-lsp'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'

export function attach(model: m.editor.ITextModel, file: string) {
  const api = window.api.app
  const java = api.java
  if (!java || !api.onJava) {
    throw new Error('Java unavailable')
  }
  const request = java
  const buffer = createNonSecureContextUuid()
  let epoch = 0
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let enabled = false
  const markers = (list: m.editor.IMarkerData[]) => {
    if (!model.isDisposed()) {
      m.editor.setModelMarkers(model, 'java-lsp', list)
    }
  }
  let hasWarning = false
  function warning(message?: string) {
    if (model.isDisposed() || (!message && !hasWarning)) {
      return
    }
    hasWarning = Boolean(message)
    m.editor.setModelMarkers(
      model,
      'java-lsp-request',
      message
        ? [
            {
              severity: m.MarkerSeverity.Warning,
              source: 'JDT LS',
              message,
              startLineNumber: 1,
              startColumn: 1,
              endLineNumber: 1,
              endColumn: 2
            }
          ]
        : []
    )
  }
  async function run(
    method: 'sync' | 'completion' | 'signature' | 'hover' | 'fixes',
    pos = new m.Position(1, 1)
  ): Promise<JavaResult> {
    if (!enabled || model.isDisposed() || model.getValueLength() > 2000000) {
      return {}
    }
    const version = model.getVersionId()
    const generation = epoch
    const current = () =>
      !disposed &&
      enabled &&
      generation === epoch &&
      !model.isDisposed() &&
      version === model.getVersionId()
    try {
      const result = await request({
        method,
        file,
        version,
        buffer,
        text: model.getValue(),
        position: { line: pos.lineNumber - 1, character: pos.column - 1 }
      })
      if (!current()) {
        return {}
      }
      if (result.busy) {
        warning(
          translate(
            'settings.java.busy',
            'Java assistance is active in another editor. Close that editor to use it here.'
          )
        )
      } else {
        warning()
      }
      return result
    } catch (e) {
      if (current()) {
        warning(String(e))
      }
      return {}
    }
  }
  async function refresh() {
    const generation = ++epoch
    enabled = false
    markers([])
    warning()
    const status = await request({ method: 'status' }).catch((error: unknown) => {
      if (!disposed && generation === epoch) {
        warning(String(error))
      }
      return undefined
    })
    const root = status?.root
    if (
      disposed ||
      generation !== epoch ||
      !root ||
      !javaPathKey(file).startsWith(`${javaPathKey(root)}/`)
    ) {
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
    if ('released' in event) {
      if (enabled && javaPathKey(event.released) === javaPathKey(file)) {
        void run('sync')
      }
      return
    }
    if (
      !enabled ||
      model.isDisposed() ||
      event.buffer !== buffer ||
      javaPathKey(event.file) !== javaPathKey(file) ||
      event.version !== model.getVersionId()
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
    ...registerProviders(model, run)
  ]
  void refresh()
  return () => {
    disposed = true
    clearTimeout(timer)
    unsubscribe()
    subs.forEach((s) => s.dispose())
    markers([])
    warning()
    if (!enabled) {
      return
    }
    void request({
      method: 'close',
      file,
      buffer,
      version: 0,
      text: '',
      position: { line: 0, character: 0 }
    }).catch((error: unknown) => console.warn('Could not close Java document', error))
  }
}

function registerProviders(
  model: m.editor.ITextModel,
  run: (
    method: 'completion' | 'signature' | 'hover' | 'fixes',
    pos: m.Position
  ) => Promise<JavaResult>
) {
  return [
    m.languages.registerCompletionItemProvider('java', {
      triggerCharacters: ['.', '@'],
      async provideCompletionItems(current, pos, _, token) {
        if (current !== model) {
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
}
