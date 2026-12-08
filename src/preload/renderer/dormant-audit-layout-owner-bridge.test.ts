import { describe, expect, it, vi } from 'vitest'
import { LAYOUT_OWNER_GLOBAL } from '../../shared/workspace-layout/layout-owner-startup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'

const exposeInMainWorld = vi.fn()
vi.mock('electron', () => ({
  contextBridge: { exposeInMainWorld }
}))

describe.runIf(!ORCA_LAYOUT_OWNER_IS_MAIN)('switch-off parity: preload layout-owner bridge', () => {
  it('does not warn, expose __orcaLayoutOwner, or pass --orca-layout-owner on shipped builds', async () => {
    expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
    const { exposeLayoutOwner } = await import('./layout-owner-bridge')
    const { sharedPreloadWindowArguments } =
      await import('../../main/window/shared-preload-window-arguments')

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const prevContextIsolated = process.contextIsolated
    Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true })
    try {
      exposeLayoutOwner(['electron'])
      expect(warnSpy).not.toHaveBeenCalled()
      expect(exposeInMainWorld).not.toHaveBeenCalledWith(LAYOUT_OWNER_GLOBAL, expect.anything())
      expect(
        sharedPreloadWindowArguments().some((arg) => arg.startsWith('--orca-layout-owner='))
      ).toBe(false)
    } finally {
      warnSpy.mockRestore()
      Object.defineProperty(process, 'contextIsolated', {
        value: prevContextIsolated,
        configurable: true
      })
    }
  })
})
