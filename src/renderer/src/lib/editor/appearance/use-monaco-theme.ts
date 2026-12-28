import { useEffect, useState } from 'react'
import { useDocumentDarkTheme } from '@/hooks/theme/use-document-dark-theme'
import { useForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import { useCodeEditorThemeStore } from '@/store/appearance/code-editor-theme'

const definedThemes = new Set<string>()

type PluginMonacoTheme = NonNullable<ReturnType<typeof useCodeEditorThemeStore.getState>['monaco']>

// Why outside the hook: the React compiler cannot lower dynamic imports inside a hook.
async function definePluginMonacoTheme(theme: PluginMonacoTheme): Promise<void> {
  // Why lazy: surfaces that never show an editor must not load Monaco for a theme.
  const [monaco, data] = await Promise.all([
    import('monaco-editor'),
    import('@/lib/monaco-languages/markdown-monaco-theme-rules').then(
      ({ monacoThemeDataWithMarkdown }) => monacoThemeDataWithMarkdown(theme.data),
      // Why: markdown colors are extra; a failed chunk must not keep the theme undefined.
      () => theme.data
    )
  ])
  monaco.editor.defineTheme(theme.name, data)
  definedThemes.add(theme.name)
}

/** The Monaco theme every editor surface uses: the editor or app theme's, else the built-in.
 *  `isDarkOverride` passes an already resolved app mode; a separate editor theme's base wins. */
export function useMonacoTheme(isDarkOverride?: boolean): string {
  const documentDark = useDocumentDarkTheme()
  const editorBase = useCodeEditorThemeStore((state) => state.override?.base)
  const isDark = editorBase ? editorBase === 'dark' : (isDarkOverride ?? documentDark)
  const pluginTheme = useCodeEditorThemeStore((state) => state.monaco)
  const forcedColors = useForcedColorsPalette()
  const [defined, setDefined] = useState(() => definedThemes)

  useEffect(() => {
    // Why forced colors: the high-contrast theme wins, so loading Monaco for a plugin theme is waste.
    if (forcedColors || !pluginTheme || definedThemes.has(pluginTheme.name)) {
      return
    }
    // Why no cancel: themes are only ever added, so a late define is still true. Dropping it when forced
    // colors turned on mid-load left this editor on the built-in after they turned off again.
    void definePluginMonacoTheme(pluginTheme).then(() => setDefined(new Set(definedThemes)))
  }, [forcedColors, pluginTheme])

  // Why: OS forced colors win over every theme; Monaco's high-contrast themes follow the OS canvas.
  if (forcedColors) {
    return forcedColors.dark ? 'hc-black' : 'hc-light'
  }
  // Why the built-in until defined: Monaco silently ignores a theme name it doesn't know yet.
  return pluginTheme && defined.has(pluginTheme.name) ? pluginTheme.name : isDark ? 'vs-dark' : 'vs'
}
