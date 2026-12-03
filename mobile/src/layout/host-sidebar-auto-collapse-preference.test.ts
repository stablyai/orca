import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as HostSidebarAutoCollapseModule from './host-sidebar-auto-collapse-preference'

vi.mock('@react-native-async-storage/async-storage', async () => {
  const { createInMemoryAsyncStorage } = await import('../test-support/in-memory-async-storage')
  return { default: createInMemoryAsyncStorage() }
})

const KEY = 'orca:hostSidebarAutoCollapse'

beforeEach(async () => {
  const { default: storage } = await import('@react-native-async-storage/async-storage')
  await storage.removeItem(KEY)
})

type PreferenceModule = typeof HostSidebarAutoCollapseModule

async function open(saved?: string) {
  vi.resetModules()
  const { default: storage } = await import('@react-native-async-storage/async-storage')
  if (saved !== undefined) {
    await storage.setItem(KEY, saved)
  }
  const mirrored = await import('../storage/mirrored-storage-keys')
  const releaseMirror = mirrored.retainMirroredStorage([KEY])
  const pref: PreferenceModule = await import('./host-sidebar-auto-collapse-preference')
  const { createElement } = await import('react')
  const { act, create } = await import('react-test-renderer')

  // Allow the initial module-load reload() microtasks to settle before reading initial state.
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  const shown = (): boolean => {
    let value = false
    function Probe(): null {
      value = pref.useHostSidebarAutoCollapse()
      return null
    }
    let renderer: ReturnType<typeof create> | null = null
    act(() => {
      renderer = create(createElement(Probe))
    })
    act(() => renderer?.unmount())
    return value
  }

  return {
    pref,
    storage,
    mirrored,
    shown,
    stored: () => storage.getItem(KEY),
    cleanup: releaseMirror
  }
}

describe('host sidebar auto-collapse preference', () => {
  it('defaults to false and only enables on exact "true"', async () => {
    const fresh = await open()
    expect(fresh.shown()).toBe(false)
    fresh.cleanup()

    const invalid = await open('yes')
    expect(invalid.shown()).toBe(false)
    invalid.cleanup()

    const enabled = await open('true')
    expect(enabled.shown()).toBe(true)
    enabled.cleanup()
  })

  it('persists toggles to storage and mirrors them for synchronous shell init reads', async () => {
    const page = await open()
    expect(page.shown()).toBe(false)

    await page.pref.setHostSidebarAutoCollapse(true)
    expect(page.shown()).toBe(true)
    expect(await page.stored()).toBe('true')
    expect(page.mirrored.readMirroredStorage([KEY])).toEqual({ [KEY]: 'true' })
    page.cleanup()

    const reopened = await open('true')
    expect(reopened.shown()).toBe(true)
    await reopened.pref.setHostSidebarAutoCollapse(false)
    expect(reopened.shown()).toBe(false)
    expect(await reopened.stored()).toBe('false')
    reopened.cleanup()
  })

  it('keeps a newer user toggle when an earlier storage read resolves afterwards', async () => {
    vi.resetModules()
    const { default: storage } = await import('@react-native-async-storage/async-storage')
    let resolveInitialRead!: (value: string | null) => void
    const pendingRead = new Promise<string | null>((resolve) => {
      resolveInitialRead = resolve
    })
    vi.spyOn(storage, 'getItem').mockImplementationOnce(() => pendingRead)

    const pref = await import('./host-sidebar-auto-collapse-preference')
    const savePromise = pref.setHostSidebarAutoCollapse(true)
    resolveInitialRead('false')
    await savePromise

    const { createElement } = await import('react')
    const { act, create } = await import('react-test-renderer')
    let value = false
    function Probe(): null {
      value = pref.useHostSidebarAutoCollapse()
      return null
    }
    let renderer: ReturnType<typeof create> | null = null
    act(() => {
      renderer = create(createElement(Probe))
    })
    act(() => renderer?.unmount())
    expect(value).toBe(true)
  })

  it('recovers the write chain after a storage write rejection', async () => {
    const page = await open()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(page.storage, 'setItem').mockRejectedValueOnce(new Error('disk full'))

    await page.pref.setHostSidebarAutoCollapse(true)
    await page.pref.setHostSidebarAutoCollapse(false)

    expect(await page.stored()).toBe('false')
    expect(page.shown()).toBe(false)
    warn.mockRestore()
    page.cleanup()
  })
})
