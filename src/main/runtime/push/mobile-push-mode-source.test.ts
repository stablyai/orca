import { describe, expect, it, vi } from 'vitest'
import { MobilePushModeSource } from './mobile-push-mode-source'

type Listener = () => void

describe('MobilePushModeSource', () => {
  it('fails closed while the store is unreadable and follows Settings once it appears', () => {
    let store: {
      getSettings: () => unknown
      onSettingsChanged: (l: Listener) => () => void
    } | null = null
    const listeners = new Set<Listener>()
    let saved: string = 'full'
    const runtime = {
      requireStore: () => {
        if (!store) {
          throw new Error('runtime_unavailable')
        }
        return store
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub supplies only requireStore.
    const source = new MobilePushModeSource(runtime as never, {})
    const target = { start: vi.fn(), stopForModeOff: vi.fn() }
    source.gate(target)

    expect(source.current()).toBe('disabled')
    expect(target.start).not.toHaveBeenCalled()

    store = {
      getSettings: () => ({ notifications: { mobilePushMode: saved } }),
      onSettingsChanged: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      }
    }
    expect(source.current()).toBe('full')
    expect(target.start).toHaveBeenCalledTimes(1)

    saved = 'disabled'
    for (const listener of listeners) {
      listener()
    }
    expect(target.stopForModeOff).toHaveBeenCalledTimes(1)
  })
})
