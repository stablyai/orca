// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import type { WarpThemeImportPreviewTheme } from '../../../../../../shared/terminal-themes/terminal-custom-themes'
import { useWarpThemeImport } from './useWarpThemeImport'

vi.mock('sonner', () => ({ toast: { success: vi.fn() } }))

afterEach(() => vi.unstubAllGlobals())

const theme: WarpThemeImportPreviewTheme = {
  id: 'custom:warp:dusk',
  name: 'Dusk',
  source: 'warp',
  mode: 'dark',
  terminal: { background: '#101010', foreground: '#f0f0f0', red: '#ff5555' },
  importedAt: '2026-01-01T00:00:00.000Z',
  selectionValue: 'custom:warp:dusk'
}

it('keeps the dialog open with the error when the save fails, and imports once it succeeds', async () => {
  const settings = getDefaultSettings('/home/test')
  useAppStore.setState({ settings })
  const set = vi
    .fn()
    .mockRejectedValueOnce(
      new Error("Error invoking remote method 'settings:set': Error: disk full")
    )
    .mockImplementation(async (updates) => ({ ...settings, ...updates }))
  vi.stubGlobal('api', {
    settings: {
      set,
      previewWarpThemeImport: vi
        .fn()
        .mockResolvedValue({ found: true, themes: [theme], skippedFiles: [] })
    }
  })
  const { result } = renderHook(() => useWarpThemeImport(settings))
  await act(() => result.current.handleClick())

  await act(() => result.current.handleApply())
  expect(result.current.open).toBe(true)
  expect(result.current.applyError).toBe('disk full')
  expect(toast.success).not.toHaveBeenCalled()

  await act(() => result.current.handleApply())
  expect(result.current.open).toBe(false)
  expect(toast.success).toHaveBeenCalledTimes(1)
  expect(useAppStore.getState().settings?.terminalCustomThemes?.map((t) => t.id)).toEqual([
    'custom:warp:dusk'
  ])
})
