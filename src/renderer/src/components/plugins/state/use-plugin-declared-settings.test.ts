// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginSettingContribution } from '../../../../../shared/plugins/contributions/plugin-settings-contribution'
import { usePluginDeclaredSettings } from './use-plugin-declared-settings'

const pluginKey = 'acme.notes'
const setting = (key: string): PluginSettingContribution => ({
  key,
  title: key,
  type: 'string'
})

function snapshot(): { settings: PluginSettingContribution[]; values: Record<string, string> } {
  return { settings: [], values: {} }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('usePluginDeclaredSettings', () => {
  it('lets accepted queued writes finish after the page closes without reloading it', async () => {
    let finishFirst: (value: { ok: true }) => void = () => undefined
    const setSetting = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<{ ok: true }>((resolve) => {
            finishFirst = resolve
          })
      )
      .mockResolvedValue({ ok: true })
    const getSettings = vi.fn(async () => snapshot())
    vi.stubGlobal('api', { plugins: { getSettings, setSetting } })

    const view = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      void view.result.current.write(setting('first'), '1')
    })
    await act(async () => {})
    expect(setSetting).toHaveBeenCalledTimes(1)

    act(() => {
      void view.result.current.write(setting('second'), '2')
    })
    view.unmount()
    await act(async () => {
      finishFirst({ ok: true })
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(setSetting).toHaveBeenCalledTimes(2)
    expect(setSetting).toHaveBeenLastCalledWith({
      pluginKey,
      key: 'second',
      value: '2'
    })
    expect(getSettings).toHaveBeenCalledTimes(1)
  })

  it('reports whether a write succeeded', async () => {
    const setSetting = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'nope' })
      .mockResolvedValueOnce({ ok: true })
    vi.stubGlobal('api', {
      plugins: {
        getSettings: vi.fn(async () => snapshot()),
        setSetting
      }
    })

    const view = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    let saved: boolean | undefined
    await act(async () => {
      saved = await view.result.current.write(setting('first'), '1')
    })
    expect(saved).toBe(false)
    expect(view.result.current.errors.first).toBe('nope')
    await act(async () => {
      saved = await view.result.current.write(setting('first'), '2')
    })
    expect(saved).toBe(true)
    expect(view.result.current.errors.first).toBeUndefined()
  })

  it('keeps a running action while another setting changes, then clears finished notices on edits', async () => {
    let finishAction: (status: 'success') => void = () => undefined
    const runSettingAction = vi.fn(
      () =>
        new Promise<'success'>((resolve) => {
          finishAction = resolve
        })
    )
    vi.stubGlobal('api', {
      plugins: {
        getSettings: vi.fn(async () => snapshot()),
        setSetting: vi.fn(async () => ({ ok: true })),
        runSettingAction
      }
    })

    const view = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      view.result.current.runAction('action')
    })
    await act(async () => {})
    expect(view.result.current.action).toEqual({ id: 'action', status: 'running' })

    act(() => {
      void view.result.current.write(setting('first'), '1')
    })
    expect(view.result.current.action).toEqual({ id: 'action', status: 'running' })

    await act(async () => {
      finishAction('success')
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(view.result.current.action).toEqual({ id: 'action', status: 'success' })

    await act(async () => {
      await view.result.current.write(setting('first'), '2')
    })
    expect(view.result.current.action).toBeNull()
  })

  it('preserves write order across a plugin form remount', async () => {
    let releaseAction: (status: 'success') => void = () => undefined
    const runSettingAction = vi.fn(
      () =>
        new Promise<'success'>((resolve) => {
          releaseAction = resolve
        })
    )
    const writes: string[] = []
    const setSetting = vi.fn(async ({ value }: { value?: unknown }) => {
      writes.push(String(value))
      return { ok: true as const }
    })
    vi.stubGlobal('api', {
      plugins: {
        getSettings: vi.fn(async () => snapshot()),
        setSetting,
        runSettingAction
      }
    })

    const first = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      first.result.current.runAction('go')
    })
    await act(async () => {})
    act(() => {
      void first.result.current.write(setting('same'), 'old')
    })
    first.unmount()

    const second = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      void second.result.current.write(setting('same'), 'new')
    })
    await act(async () => {})
    expect(writes).toEqual([])

    await act(async () => {
      releaseAction('success')
      for (let index = 0; index < 12; index++) {
        await Promise.resolve()
      }
    })
    expect(writes).toEqual(['old', 'new'])
  })

  it('refreshes the active form when an earlier instance finishes a queued write', async () => {
    let releaseAction: (status: 'success') => void = () => undefined
    let saved = 'old'
    const getSettings = vi.fn(async () => ({ settings: [], values: { same: saved } }))
    const setSetting = vi.fn(async () => {
      saved = 'new'
      return { ok: true as const }
    })
    const runSettingAction = vi.fn(
      () =>
        new Promise<'success'>((resolve) => {
          releaseAction = resolve
        })
    )
    vi.stubGlobal('api', {
      plugins: { getSettings, setSetting, runSettingAction }
    })

    const first = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      first.result.current.runAction('go')
    })
    await act(async () => {})
    act(() => {
      void first.result.current.write(setting('same'), 'old')
    })
    first.unmount()

    const second = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    expect(second.result.current.snapshot?.values).toEqual({ same: 'old' })

    await act(async () => {
      releaseAction('success')
      for (let index = 0; index < 16; index++) {
        await Promise.resolve()
      }
    })
    expect(second.result.current.snapshot?.values).toEqual({ same: 'new' })
  })

  it('marks a watcher-triggered reload as refreshing until the newer snapshot arrives', async () => {
    let releaseAction: (status: 'success') => void = () => undefined
    let releaseReload: (value: {
      settings: PluginSettingContribution[]
      values: Record<string, string>
    }) => void = () => undefined
    let saved = 'old'
    let call = 0
    const getSettings = vi.fn(async () => {
      call++
      if (call <= 2) {
        return { settings: [], values: { same: 'old' } }
      }
      return new Promise<{ settings: PluginSettingContribution[]; values: Record<string, string> }>(
        (resolve) => {
          releaseReload = resolve
        }
      )
    })
    const setSetting = vi.fn(async () => {
      saved = 'new'
      return { ok: true as const }
    })
    const runSettingAction = vi.fn(
      () =>
        new Promise<'success'>((resolve) => {
          releaseAction = resolve
        })
    )
    vi.stubGlobal('api', {
      plugins: { getSettings, setSetting, runSettingAction }
    })

    const first = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    act(() => {
      first.result.current.runAction('go')
    })
    await act(async () => {})
    act(() => {
      void first.result.current.write(setting('same'), 'old')
    })
    first.unmount()

    const second = renderHook(() => usePluginDeclaredSettings(pluginKey))
    await act(async () => {})
    expect(second.result.current.refreshing).toBe(false)

    await act(async () => {
      releaseAction('success')
      for (let index = 0; index < 16; index++) {
        await Promise.resolve()
      }
    })
    expect(getSettings).toHaveBeenCalledTimes(3)
    expect(second.result.current.refreshing).toBe(true)

    await act(async () => {
      releaseReload({ settings: [], values: { same: saved } })
      for (let index = 0; index < 8; index++) {
        await Promise.resolve()
      }
    })
    expect(second.result.current.refreshing).toBe(false)
    expect(second.result.current.snapshot?.values).toEqual({ same: 'new' })
  })
})
