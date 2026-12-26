// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hydrateBotPins, toggleBotPin } from './bot-pins'

const KEY = 'orca.botSidebarPins.v1'

const mocks = vi.hoisted((): { toasts: string[]; errors: string[] } => ({ toasts: [], errors: [] }))
vi.mock('sonner', () => ({
  toast: Object.assign((text: string) => mocks.toasts.push(text), {
    error: (text: string) => mocks.errors.push(text)
  })
}))

const readPins = (): unknown => JSON.parse(localStorage.getItem(KEY) ?? 'null')
const resetStorage = (): void => {
  hydrateBotPins()
  localStorage.clear()
  window.dispatchEvent(new StorageEvent('storage', { key: null }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  mocks.toasts.length = mocks.errors.length = 0
  resetStorage()
})

describe('toggleBotPin toast feedback', () => {
  it('pins and unpins bots, group chats and folders without a toast', () => {
    hydrateBotPins()
    localStorage.setItem(KEY, JSON.stringify({ keys: [], folded: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))

    expect(toggleBotPin('local/ada', true)).toBe(true)
    toggleBotPin('local/crew', false)
    toggleBotPin('folder:work', false)
    expect(readPins()).toEqual({
      keys: ['local/ada', 'local/crew', 'folder:work'],
      folded: false
    })

    expect(toggleBotPin('local/crew', false)).toBe(true)
    expect(readPins()).toEqual({ keys: ['local/ada', 'folder:work'], folded: false })
    expect(mocks.toasts).toEqual([])
    expect(mocks.errors).toEqual([])
  })

  it('reports a failed save for both pinning and unpinning', () => {
    hydrateBotPins()
    localStorage.setItem(KEY, JSON.stringify({ keys: ['local/ada'], folded: false }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))
    vi.stubGlobal('localStorage', {
      getItem: () => '{"keys":["local/ada"],"folded":false}',
      setItem: () => {
        throw new Error('quota exceeded')
      }
    })

    expect(toggleBotPin('local/ada', false)).toBe(false)
    expect(toggleBotPin('folder:work', false)).toBe(false)
    expect(mocks.errors).toEqual([
      'Could not save pins on this device.',
      'Could not save pins on this device.'
    ])
    expect(mocks.toasts).toEqual([])
  })
})
