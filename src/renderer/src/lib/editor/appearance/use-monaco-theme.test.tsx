// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ForcedColorsPalette } from '@/lib/terminal/appearance/forced-colors-terminal-theme'
import { useCodeEditorThemeStore } from '@/store/appearance/code-editor-theme'
import { useMonacoTheme } from './use-monaco-theme'

const defineTheme = vi.hoisted(() => vi.fn())
vi.mock('monaco-editor', () => ({ editor: { defineTheme } }))
vi.mock('@/lib/monaco-languages/markdown-monaco-theme-rules', () => ({
  monacoThemeDataWithMarkdown: (data: unknown) => data
}))
vi.mock('@/hooks/theme/use-document-dark-theme', () => ({ useDocumentDarkTheme: () => true }))
const forced = vi.hoisted((): { current: ForcedColorsPalette | null } => ({ current: null }))
vi.mock('@/hooks/theme/use-forced-colors-palette', () => ({
  useForcedColorsPalette: () => forced.current
}))

afterEach(() => {
  cleanup()
  forced.current = null
  useCodeEditorThemeStore.setState({ monaco: null, override: null })
})

const HIGH_CONTRAST: ForcedColorsPalette = {
  dark: true,
  canvas: '#000000',
  canvasText: '#ffffff',
  highlight: '#1aebff',
  highlightText: '#000000'
}

function pluginTheme(name: string) {
  return { name, data: { base: 'vs-dark' as const, inherit: true, rules: [], colors: {} } }
}

const flushThemeLoad = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))

it('shows a plugin theme that finished loading while forced colors were on, once they turn off', async () => {
  // A theme that loads normally first, so this editor holds its own copy of the defined themes.
  useCodeEditorThemeStore.setState({ monaco: pluginTheme('plugin-theme-loaded-first') })
  const { result, rerender } = renderHook(() => useMonacoTheme())
  await flushThemeLoad()
  expect(result.current).toBe('plugin-theme-loaded-first')

  const name = 'plugin-theme-loaded-under-forced-colors'
  act(() => useCodeEditorThemeStore.setState({ monaco: pluginTheme(name) }))
  // Forced colors turn on while that theme is still loading.
  forced.current = HIGH_CONTRAST
  rerender()
  expect(result.current).toBe('hc-black')
  await flushThemeLoad()
  expect(defineTheme).toHaveBeenCalledWith(name, expect.anything())
  forced.current = null
  rerender()
  expect(result.current).toBe(name)
})
