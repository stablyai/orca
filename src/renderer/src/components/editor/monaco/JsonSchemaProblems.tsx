import { useEffect, useRef, useState } from 'react'
import { AlertCircle, AlertTriangle } from 'lucide-react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { Button } from '../../ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { useTranslate } from '@/i18n/use-translate'

const MAX_DISPLAYED_PROBLEMS = 100

type ProblemRow = {
  id: string
  marker: editor.IMarker
}

function buildProblemRows(markers: readonly editor.IMarker[]): ProblemRow[] {
  const seen = new Map<string, number>()
  return markers.slice(0, MAX_DISPLAYED_PROBLEMS).map((marker) => {
    const base = `${marker.startLineNumber}:${marker.startColumn}:${marker.endLineNumber}:${marker.endColumn}:${marker.message}`
    const count = (seen.get(base) ?? 0) + 1
    seen.set(base, count)
    return { id: count === 1 ? base : `${base}#${count}`, marker }
  })
}

export function JsonSchemaProblems({
  editor: instance
}: {
  editor: editor.IStandaloneCodeEditor | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [markers, setMarkers] = useState<editor.IMarker[]>([])
  const pendingJumpFocusRef = useRef(false)

  useEffect(() => {
    if (!instance) {
      setMarkers([])
      setOpen(false)
      return
    }
    const refresh = (): void => {
      const model = instance.getModel()
      const next =
        model?.getLanguageId() === 'json'
          ? monaco.editor
              .getModelMarkers({ resource: model.uri })
              .filter((marker) => marker.owner === 'json')
          : []
      setMarkers(next)
      if (next.length === 0) {
        setOpen(false)
      }
    }
    refresh()
    const changed = monaco.editor.onDidChangeMarkers((uris) => {
      const model = instance.getModel()
      if (!model) {
        return
      }
      const target = model.uri.toString()
      if (uris.some((uri) => uri.toString() === target)) {
        refresh()
      }
    })
    const modelChanged = instance.onDidChangeModel(refresh)
    const languageChanged = instance.onDidChangeModelLanguage(refresh)
    return () => {
      changed.dispose()
      modelChanged.dispose()
      languageChanged.dispose()
    }
  }, [instance])

  if (markers.length === 0) {
    return null
  }

  const hasError = markers.some((marker) => marker.severity >= monaco.MarkerSeverity.Error)
  const label = t('editor.jsonSchemaProblems', 'JSON problems')
  const rows = buildProblemRows(markers)

  return (
    <div className="absolute right-5 bottom-5 z-10 rounded-md bg-popover/95 shadow-floating">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline-strong" size="toolbar">
            {hasError ? (
              <AlertCircle className="size-3.5 shrink-0 text-destructive" aria-hidden="true" />
            ) : (
              <AlertTriangle className="size-3.5 shrink-0 text-status-warning" aria-hidden="true" />
            )}
            <span>
              {label} ({markers.length})
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="end"
          wheelScroll
          aria-label={label}
          className="w-96"
          onCloseAutoFocus={(event) => {
            const shouldFocus = pendingJumpFocusRef.current
            pendingJumpFocusRef.current = false
            if (event.defaultPrevented || !shouldFocus) {
              return
            }
            event.preventDefault()
            instance?.focus()
          }}
        >
          <ul aria-label={label} className="max-h-64 space-y-0.5 overflow-y-auto scrollbar-sleek">
            {rows.map(({ id, marker }) => (
              <li key={id}>
                <Button
                  variant="ghost-inset"
                  size="sm"
                  className="h-auto w-full items-start justify-start text-left whitespace-normal"
                  onClick={() => {
                    pendingJumpFocusRef.current = true
                    setOpen(false)
                    instance?.revealLineInCenter(marker.startLineNumber)
                    instance?.setPosition({
                      lineNumber: marker.startLineNumber,
                      column: marker.startColumn
                    })
                  }}
                >
                  {marker.severity >= monaco.MarkerSeverity.Error ? (
                    <AlertCircle
                      className="mt-0.5 size-3.5 shrink-0 text-destructive"
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="mt-0.5 size-3.5 shrink-0 text-status-warning"
                      aria-hidden="true"
                    />
                  )}
                  <span className="min-w-0 flex-1 wrap-anywhere text-xs">
                    <span className="mr-1.5 font-mono text-muted-foreground tabular-nums">
                      {marker.startLineNumber}:{marker.startColumn}
                    </span>
                    <span>{marker.message}</span>
                  </span>
                </Button>
              </li>
            ))}
          </ul>
          {markers.length > MAX_DISPLAYED_PROBLEMS && (
            <p className="mt-1.5 border-t border-border/60 pt-1.5 text-xs text-muted-foreground">
              {t('editor.jsonSchemaProblemsTruncated', 'Showing first {{shown}} of {{total}}', {
                shown: MAX_DISPLAYED_PROBLEMS,
                total: markers.length
              })}
            </p>
          )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
