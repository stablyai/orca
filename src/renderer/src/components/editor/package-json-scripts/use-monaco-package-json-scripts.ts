import { useEffect } from 'react'
import type { editor } from 'monaco-editor'
import { monaco } from '@/lib/editor/monaco/monaco-setup'
import { useTranslate } from '@/i18n/use-translate'
import { createNewTerminalTab } from '@/components/terminal/tab-lifecycle/terminal-tab-create'
import { requestEditorFileSave } from '@/components/editor/autosave/editor-autosave'
import { useAppStore } from '@/store/index'
import { firstOpenFileById } from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  findPackageJsonPackageManagerField,
  findPackageJsonScriptLocations,
  isPackageJsonPath
} from '../../../../../shared/package-json/package-json-script-locations'
import { buildRunScriptCommand } from '../../../../../shared/package-json/package-json-script-command'
import {
  getPackageManagerName,
  type PackageManagerName
} from '../../../../../shared/workspace-setup/setup-script-package-manager-suggestion'
import {
  resolvePackageJsonScriptRunTarget,
  type PackageJsonScriptRunTarget
} from './package-json-script-run-target'

const RUN_GLYPH_CLASS = 'orca-package-script-run'
const REFRESH_DELAY_MS = 150
const HOVER_FONT_SIZE_VAR = '--orca-package-script-hover-font-size'
const HOVER_LINE_HEIGHT_VAR = '--orca-package-script-hover-line-height'

/** ▶ in the glyph margin of each top-level package.json script; a click runs it in a new terminal. */
export function useMonacoPackageJsonScripts(
  mountedEditor: editor.IStandaloneCodeEditor | null,
  fileId: string,
  filePath: string,
  enabled: boolean
): void {
  const t = useTranslate()

  useEffect(() => {
    const ed = mountedEditor
    if (!ed || !enabled || !isPackageJsonPath(filePath)) {
      return
    }
    let disposed = false
    let target: PackageJsonScriptRunTarget | null = null
    // Keyed by decoration id: a glyph moved by an edit keeps its own script until the next refresh.
    let scriptsByDecorationId = new Map<string, string>()
    let refreshTimer: ReturnType<typeof setTimeout> | null = null
    const glyphs = ed.createDecorationsCollection()
    // Orca's file editor hides the glyph margin; show it only where the ▶ lives.
    ed.updateOptions({ glyphMargin: true })
    // Why: Monaco sizes code hovers to the editor font but leaves the glyph hover at the page's 16px.
    const syncHoverFont = (): void => {
      const { fontSize, lineHeight } = ed.getOption(monaco.editor.EditorOption.fontInfo)
      const node = ed.getDomNode()
      node?.style.setProperty(HOVER_FONT_SIZE_VAR, `${fontSize}px`)
      node?.style.setProperty(HOVER_LINE_HEIGHT_VAR, `${lineHeight / fontSize}`)
    }
    syncHoverFont()
    const fontSub = ed.onDidChangeConfiguration((e) => {
      if (e.hasChanged(monaco.editor.EditorOption.fontInfo)) {
        syncHoverFont()
      }
    })

    const packageManagerFor = (
      text: string,
      resolved: PackageJsonScriptRunTarget
    ): PackageManagerName =>
      getPackageManagerName(findPackageJsonPackageManagerField(text)) ??
      resolved.fallbackPackageManager

    const refresh = (): void => {
      const model = ed.getModel()
      if (disposed || !model || !target) {
        glyphs.clear()
        scriptsByDecorationId = new Map()
        return
      }
      const text = model.getValue()
      const packageManager = packageManagerFor(text, target)
      const names: string[] = []
      const lines = new Set<number>()
      const decorations: editor.IModelDeltaDecoration[] = []
      for (const script of findPackageJsonScriptLocations(text)) {
        const command = buildRunScriptCommand(packageManager, script.name)
        if (!command || lines.has(script.line)) {
          continue
        }
        lines.add(script.line)
        names.push(script.name)
        decorations.push({
          range: new monaco.Range(script.line, 1, script.line, 1),
          options: {
            glyphMarginClassName: RUN_GLYPH_CLASS,
            glyphMarginHoverMessage: {
              value: t('auto.components.editor.MonacoEditor.5b155e6ce8', 'Run {{value0}}', {
                value0: command
              })
            },
            stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges
          }
        })
      }
      const ids = glyphs.set(decorations)
      scriptsByDecorationId = new Map(ids.map((id, i) => [id, names[i]]))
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
    const runScript = async (model: editor.ITextModel, scriptName: string): Promise<void> => {
      // The script runs from disk, so what the user sees must be saved first; a failed save runs nothing.
      if (firstOpenFileById(useAppStore.getState().openFiles, fileId)?.isDirty) {
        try {
          await requestEditorFileSave({ fileId })
        } catch {
          return
        }
      }
      const resolved = target
      if (disposed || ed.getModel() !== model || !resolved) {
        return
      }
      const command = buildRunScriptCommand(
        packageManagerFor(model.getValue(), resolved),
        scriptName
      )
      if (command) {
        createNewTerminalTab(resolved.worktreeId, undefined, {
          startupCwd: resolved.packageDir,
          command
        })
      }
    }
    const mouseSub = ed.onMouseDown((e) => {
      const line = e.target.position?.lineNumber
      const model = ed.getModel()
      if (
        !e.event.leftButton ||
        e.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN ||
        !e.target.element?.classList.contains(RUN_GLYPH_CLASS) ||
        line === undefined ||
        !model
      ) {
        return
      }
      const decoration = model.getLineDecorations(line).find((d) => scriptsByDecorationId.has(d.id))
      const scriptName = decoration && scriptsByDecorationId.get(decoration.id)
      if (!scriptName) {
        return
      }
      e.event.preventDefault()
      e.event.stopPropagation()
      void runScript(model, scriptName)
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
      fontSub.dispose()
      ed.getDomNode()?.style.removeProperty(HOVER_FONT_SIZE_VAR)
      ed.getDomNode()?.style.removeProperty(HOVER_LINE_HEIGHT_VAR)
      glyphs.clear()
      ed.updateOptions({ glyphMargin: false })
    }
  }, [mountedEditor, fileId, filePath, enabled, t])
}
