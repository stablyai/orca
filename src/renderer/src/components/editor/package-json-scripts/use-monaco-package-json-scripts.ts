import { useEffect, useRef } from 'react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { useTranslate } from '@/i18n/use-translate'
import { createNewTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-create'
import {
  findPackageJsonScriptLocations,
  isPackageJsonPath
} from '../../../../../shared/package-json/package-json-script-locations'
import { buildRunScriptCommand } from '../../../../../shared/package-json/package-json-script-command'
import {
  resolvePackageJsonScriptRunTarget,
  type PackageJsonScriptRunTarget
} from './package-json-script-run-target'

const RUN_GLYPH_CLASS = 'orca-package-script-run'
const REFRESH_DELAY_MS = 150

/** ▶ in the glyph margin of each top-level package.json script; a click runs it in a new terminal. */
export function useMonacoPackageJsonScripts(
  mountedEditor: editor.IStandaloneCodeEditor | null,
  filePath: string,
  enabled: boolean
): void {
  const t = useTranslate()
  const tRef = useRef(t)
  tRef.current = t

  useEffect(() => {
    const ed = mountedEditor
    if (!ed || !enabled || !isPackageJsonPath(filePath)) {
      return
    }
    let disposed = false
    let target: PackageJsonScriptRunTarget | null = null
    let commandsByLine = new Map<number, string>()
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const glyphs = ed.createDecorationsCollection()
    // Orca's file editor hides the glyph margin; show it only where the ▶ lives.
    ed.updateOptions({ glyphMargin: true })

    const refresh = (): void => {
      const model = ed.getModel()
      if (disposed || !model || !target) {
        glyphs.clear()
        commandsByLine = new Map()
        return
      }
      const packageManager = target.packageManager
      const next = new Map<number, string>()
      const decorations: editor.IModelDeltaDecoration[] = []
      for (const script of findPackageJsonScriptLocations(model.getValue())) {
        const command = buildRunScriptCommand(packageManager, script.name)
        if (!command || next.has(script.line)) {
          continue
        }
        next.set(script.line, command)
        decorations.push({
          range: new monaco.Range(script.line, 1, script.line, 1),
          options: {
            glyphMarginClassName: RUN_GLYPH_CLASS,
            glyphMarginHoverMessage: {
              value: tRef.current(
                'auto.components.editor.MonacoEditor.5b155e6ce8',
                'Run {{value0}}',
                {
                  value0: command
                }
              )
            },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
          }
        })
      }
      commandsByLine = next
      glyphs.set(decorations)
    }

    const resolveTarget = (): void => {
      const model = ed.getModel()
      target = null
      glyphs.clear()
      if (!model) {
        return
      }
      void resolvePackageJsonScriptRunTarget(model).then((resolved) => {
        if (disposed || ed.getModel() !== model) {
          return
        }
        target = resolved
        refresh()
      })
    }

    const contentSub = ed.onDidChangeModelContent(() => {
      if (refreshTimer) {
        clearTimeout(refreshTimer)
      }
      refreshTimer = setTimeout(refresh, REFRESH_DELAY_MS)
    })
    const modelSub = ed.onDidChangeModel(resolveTarget)
    const mouseSub = ed.onMouseDown((e) => {
      const line = e.target.position?.lineNumber
      if (
        !e.event.leftButton ||
        e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        !e.target.element?.classList.contains(RUN_GLYPH_CLASS) ||
        line === undefined
      ) {
        return
      }
      const command = commandsByLine.get(line)
      if (!command || !target) {
        return
      }
      e.event.preventDefault()
      e.event.stopPropagation()
      createNewTerminalTab(target.worktreeId, undefined, {
        startupCwd: target.packageDir,
        command
      })
    })
    resolveTarget()

    return () => {
      disposed = true
      if (refreshTimer) {
        clearTimeout(refreshTimer)
      }
      contentSub.dispose()
      modelSub.dispose()
      mouseSub.dispose()
      glyphs.clear()
      ed.updateOptions({ glyphMargin: false })
    }
  }, [mountedEditor, filePath, enabled])
}
