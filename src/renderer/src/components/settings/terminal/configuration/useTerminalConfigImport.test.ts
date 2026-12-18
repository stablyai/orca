// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { useTerminalConfigImport } from './useTerminalConfigImport'

afterEach(() => vi.unstubAllGlobals())

it('reports a failed save instead of applied, and applies once the save succeeds', async () => {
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
      previewGhosttyImport: vi
        .fn()
        .mockResolvedValue({ found: true, diff: { terminalFontSize: 19 }, unsupportedKeys: [] })
    }
  })
  const { result } = renderHook(() => useTerminalConfigImport(settings))
  await act(() => result.current.handleClick('ghostty'))

  await act(() => result.current.handleApply())
  expect(result.current.applied).toBe(false)
  expect(result.current.applyError).toBe('disk full')

  await act(() => result.current.handleApply())
  expect(result.current.applied).toBe(true)
  expect(result.current.applyError).toBeNull()
  expect(useAppStore.getState().settings?.terminalFontSize).toBe(19)
})
