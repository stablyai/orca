// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { arrangePins, hydrateBotPins, readBotPins, toggleBotPin } from './bot-pins'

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

it('lists pins first for someone who had folded the old Pinned heading', () => {
  const row = (id: string) => ({ id, kind: 'bot' })
  const rows = [row('local/ada'), row('local/bo'), row('local/crew')]
  hydrateBotPins()
  localStorage.setItem(KEY, JSON.stringify({ keys: ['local/crew'], folded: true }))
  window.dispatchEvent(new StorageEvent('storage', { key: KEY }))

  const ids = arrangePins(rows, rows, readBotPins())?.rows.map(({ id }) => id)
  expect(ids).toEqual(['local/crew', 'local/ada', 'local/bo'])
})

describe('toggleBotPin toast feedback', () => {
  it('pins and unpins bots, group chats and folders without a toast', () => {
    hydrateBotPins()
    localStorage.setItem(KEY, JSON.stringify({ keys: [], folded: true }))
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }))

    expect(toggleBotPin('local/ada')).toBe(true)
    toggleBotPin('local/crew')
    toggleBotPin('folder:work')
    expect(readPins()).toEqual({ keys: ['local/ada', 'local/crew', 'folder:work'] })

    expect(toggleBotPin('local/crew')).toBe(true)
    expect(readPins()).toEqual({ keys: ['local/ada', 'folder:work'] })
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

    expect(toggleBotPin('local/ada')).toBe(false)
    expect(toggleBotPin('folder:work')).toBe(false)
    expect(mocks.errors).toEqual([
      'Could not save pins on this device.',
      'Could not save pins on this device.'
    ])
    expect(mocks.toasts).toEqual([])
  })
})
