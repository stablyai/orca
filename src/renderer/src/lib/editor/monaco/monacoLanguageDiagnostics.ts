import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import type { LanguageNavigationResult } from '../../../../../shared/language-navigation/language-navigation-contract'
import { delayUnlessAborted } from '../../../../../shared/concurrency/abort-aware-delay'

const MARKER_OWNER = 'orca-language-diagnostics'
const LINT_MARKER_OWNER = 'orca-project-lint'
const DIAGNOSTICS_DELAY_MS = 300
const DIAGNOSTICS_RETRY_DELAY_MS = 1_000
const MAX_TYPE_CHECK_RETRIES = 2

type DiagnosticItems = Exclude<
  Extract<LanguageNavigationResult, { kind: 'diagnostics' }>['items'],
  'unavailable'
>

export function installMonacoLanguageDiagnostics(
  monaco: typeof Monaco,
  supports: (model: Monaco.editor.ITextModel) => boolean,
  query: (
    model: Monaco.editor.ITextModel,
    signal: AbortSignal
  ) => Promise<LanguageNavigationResult | undefined>
): { refresh: () => void; dispose: () => void } {
  const models = new Map<Monaco.editor.ITextModel, Monaco.IDisposable[]>()
  let request: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const cancel = (): void => {
    clearTimeout(timer)
    request?.abort()
  }

  const setMarkers = (
    model: Monaco.editor.ITextModel,
    owner: string,
    items: DiagnosticItems
  ): void => {
    const severity = {
      1: monaco.MarkerSeverity.Error,
      2: monaco.MarkerSeverity.Warning,
      3: monaco.MarkerSeverity.Info,
      4: monaco.MarkerSeverity.Hint
    }
    monaco.editor.setModelMarkers(
      model,
      owner,
      items.map(({ range, message, code, source, severity: level }) => ({
        startLineNumber: range.start.line + 1,
        startColumn: range.start.character + 1,
        endLineNumber: range.end.line + 1,
        endColumn: range.end.character + 1,
        message,
        code: code === undefined ? undefined : String(code),
        source,
        severity: severity[level ?? 1]
      }))
    )
  }

  const clearMarkers = (model: Monaco.editor.ITextModel): void => {
    setMarkers(model, MARKER_OWNER, [])
    setMarkers(model, LINT_MARKER_OWNER, [])
  }

  const checkModel = async (
    model: Monaco.editor.ITextModel,
    signal: AbortSignal
  ): Promise<void> => {
    let typeCheckRetries = 0
    while (!signal.aborted && !model.isDisposed() && model.isAttachedToEditor()) {
      const result = await query(model, signal)
      if (signal.aborted || model.isDisposed()) {
        return
      }
      if (result?.kind !== 'diagnostics') {
        clearMarkers(model)
        return
      }
      if (result.items !== 'unavailable') {
        setMarkers(model, MARKER_OWNER, result.items)
        typeCheckRetries = 0
      }
      if (result.lint !== 'pending') {
        setMarkers(model, LINT_MARKER_OWNER, result.lint ?? [])
        if (result.items !== 'unavailable' || typeCheckRetries >= MAX_TYPE_CHECK_RETRIES) {
          return
        }
        typeCheckRetries++
      }
      await delayUnlessAborted(DIAGNOSTICS_RETRY_DELAY_MS, signal)
    }
  }

  const schedule = (): void => {
    cancel()
    if (!models.size) {
      return
    }
    const { signal } = (request = new AbortController())
    timer = setTimeout(() => {
      void Promise.all([...models.keys()].map((model) => checkModel(model, signal)))
    }, DIAGNOSTICS_DELAY_MS)
  }

  const watch = (model: Monaco.editor.ITextModel): void => {
    if ((model.uri.scheme === 'file' || model.uri.scheme === 'vscode-remote') && supports(model)) {
      models.set(model, [
        model.onDidChangeContent(schedule),
        model.onDidChangeAttached(() => {
          if (!model.isAttachedToEditor()) {
            clearMarkers(model)
          }
          schedule()
        })
      ])
    }
  }

  const clear = (): void => {
    cancel()
    for (const [model, subscriptions] of models) {
      subscriptions.forEach((subscription) => subscription.dispose())
      clearMarkers(model)
    }
    models.clear()
  }

  const created = monaco.editor.onDidCreateModel((model) => {
    watch(model)
    if (models.has(model)) {
      schedule()
    }
  })
  const removed = monaco.editor.onWillDisposeModel((model) => {
    const subscriptions = models.get(model)
    if (subscriptions) {
      subscriptions.forEach((subscription) => subscription.dispose())
      models.delete(model)
      schedule()
    }
  })
  const stopWatching = useAppStore.subscribe((state, previous) => {
    if (state.openFiles !== previous.openFiles || state.activeFileId !== previous.activeFileId) {
      schedule()
    }
  })

  return {
    refresh: () => {
      clear()
      monaco.editor.getModels().forEach(watch)
      schedule()
    },
    dispose: () => {
      stopWatching()
      created.dispose()
      removed.dispose()
      clear()
    }
  }
}
